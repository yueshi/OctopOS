/**
 * WebView page for the admin terminal.
 *
 * The page only renders xterm and speaks the PTY JSON wire protocol. URL
 * building, token refresh and reconnect backoff live in the RN host, which
 * injects `window.__octopTerminal.connect(url)` and receives status messages.
 */
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

type ServerFrame = {
  type: string;
  data?: unknown;
  message?: unknown;
  code?: unknown;
};

type PageMessage =
  | { type: "ready" }
  | { type: "connected" }
  | { type: "closed"; code: number; reason?: string }
  | { type: "exit"; code: number }
  | { type: "server-error"; message: string };

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage: (data: string) => void };
    __octopTerminal?: {
      connect: (url: string) => void;
      dispose: () => void;
      focus: () => void;
    };
  }
}

const root = document.getElementById("terminal");
if (!root) {
  throw new Error("terminal root missing");
}

const terminal = new Terminal({
  cursorBlink: true,
  fontSize: 13,
  lineHeight: 1.2,
  scrollback: 4000,
  fontFamily:
    '"SF Mono", Menlo, Consolas, "Roboto Mono", "Droid Sans Mono", monospace',
  theme: {
    background: "#0f1513",
    foreground: "#d7e2de",
    cursor: "#2dd4bf",
    cursorAccent: "#0f1513",
    selectionBackground: "#1f4e48",
    black: "#0f1513",
    brightBlack: "#5c6f69",
    red: "#f07167",
    green: "#7bd88f",
    yellow: "#e6c07b",
    blue: "#6cb6ff",
    magenta: "#d19bf2",
    cyan: "#2dd4bf",
    white: "#d7e2de",
  },
});
const fitAddon = new FitAddon();
terminal.loadAddon(fitAddon);
terminal.open(root);

const post = (message: PageMessage): void => {
  window.ReactNativeWebView?.postMessage(
    JSON.stringify({ source: "octop-terminal", ...message }),
  );
};

let socket: WebSocket | null = null;
let disposed = false;
let resizeTimer: ReturnType<typeof setTimeout> | null = null;

function sendInput(data: string): void {
  if (!data || !socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: "input", data }));
}

function fit(): void {
  try {
    fitAddon.fit();
  } catch {
    // The view can be zero-sized during transitions; the next resize retries.
  }
}

function pushResize(): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(
    JSON.stringify({ type: "resize", cols: terminal.cols, rows: terminal.rows }),
  );
}

function queueResize(): void {
  if (resizeTimer) clearTimeout(resizeTimer);
  resizeTimer = setTimeout(pushResize, 150);
}

function handleFrame(raw: string): void {
  let frame: ServerFrame;
  try {
    frame = JSON.parse(raw) as ServerFrame;
  } catch {
    return;
  }
  if (!frame || typeof frame.type !== "string") return;

  if (frame.type === "output" || frame.type === "history") {
    if (typeof frame.data !== "string") return;
    if (frame.type === "history") terminal.reset();
    terminal.write(frame.data);
    return;
  }
  if (frame.type === "exit") {
    const code = typeof frame.code === "number" ? frame.code : 0;
    terminal.write(`\r\n\x1b[90m[进程已退出，code=${code}]\x1b[0m\r\n`);
    post({ type: "exit", code });
    return;
  }
  if (frame.type === "error") {
    const message =
      typeof frame.message === "string" ? frame.message : "终端错误";
    terminal.write(`\r\n\x1b[31m${message}\x1b[0m\r\n`);
    post({ type: "server-error", message });
  }
}

function closeSocket(): void {
  if (!socket) return;
  const current = socket;
  socket = null;
  current.onopen = null;
  current.onmessage = null;
  current.onclose = null;
  current.onerror = null;
  try {
    current.close();
  } catch {
    // already closed
  }
}

function connect(url: string): void {
  if (disposed) return;
  closeSocket();
  terminal.focus();

  let next: WebSocket;
  try {
    next = new WebSocket(url);
  } catch (error) {
    post({ type: "closed", code: 0, reason: String(error) });
    return;
  }
  socket = next;
  next.onopen = () => {
    post({ type: "connected" });
    fit();
    pushResize();
    terminal.focus();
  };
  next.onmessage = (event) => handleFrame(String(event.data));
  next.onclose = (event) => {
    if (socket === next) socket = null;
    post({
      type: "closed",
      code: event.code,
      reason: event.reason || undefined,
    });
  };
  next.onerror = () => {
    // A close event always follows; do not double-report here.
  };
}

function dispose(): void {
  disposed = true;
  if (resizeTimer) clearTimeout(resizeTimer);
  try {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "close" }));
    }
  } catch {
    // best effort
  }
  closeSocket();
  terminal.dispose();
}

terminal.onData(sendInput);
terminal.onResize(queueResize);

const keySequences: Record<string, string> = {
  esc: "\x1b",
  tab: "\t",
  ctrlc: "\x03",
  ctrld: "\x04",
  up: "\x1b[A",
  down: "\x1b[B",
  left: "\x1b[D",
  right: "\x1b[C",
};
document.querySelectorAll<HTMLButtonElement>("[data-key]").forEach((button) => {
  button.addEventListener("click", () => {
    const sequence = keySequences[button.dataset.key ?? ""];
    if (sequence) sendInput(sequence);
    terminal.focus();
  });
});

window.addEventListener("resize", () => {
  fit();
  queueResize();
});
if (typeof ResizeObserver !== "undefined") {
  new ResizeObserver(() => {
    fit();
    queueResize();
  }).observe(root);
}

window.__octopTerminal = {
  connect,
  dispose,
  focus: () => terminal.focus(),
};

requestAnimationFrame(fit);
setTimeout(() => post({ type: "ready" }), 0);
