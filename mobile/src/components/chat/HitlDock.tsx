import { useEffect, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";

import {
  ASK_OTHER,
  allQuestionsAnswered,
  buildApprovalDecisions,
  buildRespondDecisions,
  canApprove,
  canReject,
  composeAskMessage,
  emptyAskAnswers,
  type AskAnswer,
  type AskQuestion,
  type HitlDecision,
  type HitlPolicy,
} from "../../core/chat/hitl";
import type { HitlPending } from "../../core/chat/turn-reducer";
import { color, radius } from "../../theme";

const SKIP_MESSAGE = "（用户暂时跳过了这个问题）";

/**
 * Approval / ask-user interaction docked above the composer.
 *
 * The card stays visible while the keyboard is open and keeps its action
 * buttons reachable; the transcript only records resolved decisions.
 */
export function HitlDock({
  pending,
  onDecision,
  deviceActions = false,
  onDeviceDecision,
}: {
  pending: HitlPending;
  onDecision: (decisions: HitlDecision[], policy?: HitlPolicy) => void;
  /** True when at least one action runs on the phone. */
  deviceActions?: boolean;
  onDeviceDecision?: (approved: boolean) => void;
}) {
  const ask = pending.questions.length > 0;
  const submitting = pending.submitting === true;
  return (
    <View style={styles.dock}>
      <View style={styles.header}>
        <Ionicons
          name={ask ? "chatbubble-ellipses-outline" : "shield-checkmark-outline"}
          size={16}
          color={color.warning}
        />
        <Text style={styles.title}>{ask ? "需要你的回答" : "需要你的确认"}</Text>
        <Text style={styles.meta}>
          {ask
            ? `${pending.questions.length} 个问题`
            : `${pending.actions.length} 个操作`}
        </Text>
      </View>
      {ask ? (
        <AskBody
          pending={pending}
          submitting={submitting}
          onDecision={onDecision}
        />
      ) : (
        <ApprovalBody
          pending={pending}
          submitting={submitting}
          onDecision={onDecision}
          deviceActions={deviceActions}
          onDeviceDecision={onDeviceDecision}
        />
      )}
      {pending.error ? <Text style={styles.error}>{pending.error}</Text> : null}
    </View>
  );
}

function ApprovalBody({
  pending,
  submitting,
  onDecision,
  deviceActions,
  onDeviceDecision,
}: {
  pending: HitlPending;
  submitting: boolean;
  onDecision: (decisions: HitlDecision[], policy?: HitlPolicy) => void;
  deviceActions: boolean;
  onDeviceDecision?: (approved: boolean) => void;
}) {
  const runDevice = deviceActions && onDeviceDecision;
  // Device actions resume with `respond`, which canApprove() does not treat as
  // an approval; still show the run button when the server allows respond.
  const deviceApprovalAllowed = pending.reviewConfigs.some((config) =>
    config.allowed_decisions.includes("respond"),
  );
  const approve =
    canApprove(pending.actions, pending.reviewConfigs) ||
    Boolean(runDevice && deviceApprovalAllowed);
  const reject = canReject(pending.actions, pending.reviewConfigs);
  const hasActions = pending.actions.length > 0;
  return (
    <>
      <Text style={styles.summary} numberOfLines={2}>
        {pending.summary}
      </Text>
      {pending.detail ? (
        <ScrollView style={styles.detailScroll} nestedScrollEnabled>
          <Text style={styles.detailText} selectable>
            {pending.detail}
          </Text>
        </ScrollView>
      ) : null}
      {hasActions ? (
        <>
          <View style={styles.actionsRow}>
            {reject ? (
              <Pressable
                disabled={submitting}
                onPress={() =>
                  runDevice
                    ? onDeviceDecision?.(false)
                    : onDecision(
                        buildApprovalDecisions(pending.actions, "reject").decisions,
                      )
                }
                style={[styles.button, styles.secondaryButton]}
                accessibilityLabel={runDevice ? "取消运行" : "拒绝"}
              >
                <Text style={styles.secondaryText}>
                  {runDevice ? "取消" : "拒绝"}
                </Text>
              </Pressable>
            ) : null}
            {approve ? (
              <Pressable
                disabled={submitting}
                onPress={() =>
                  runDevice
                    ? onDeviceDecision?.(true)
                    : onDecision(
                        buildApprovalDecisions(pending.actions, "approve").decisions,
                      )
                }
                style={[styles.button, styles.primaryButton]}
                accessibilityLabel={runDevice ? "运行" : "允许一次"}
              >
                <Text style={styles.primaryText}>
                  {submitting ? "提交中…" : runDevice ? "运行" : "允许一次"}
                </Text>
              </Pressable>
            ) : null}
          </View>
          {approve && !runDevice ? (
            <View style={styles.policyRow}>
              <Pressable
                disabled={submitting}
                onPress={() => {
                  const built = buildApprovalDecisions(pending.actions, "allow_tool");
                  onDecision(built.decisions, built.policy);
                }}
                accessibilityLabel="本会话允许"
              >
                <Text style={styles.link}>
                  本会话允许{pending.actions.length > 1 ? "这些工具" : "此工具"}
                </Text>
              </Pressable>
              <Pressable
                disabled={submitting}
                onPress={() => {
                  const built = buildApprovalDecisions(pending.actions, "allow_all");
                  onDecision(built.decisions, built.policy);
                }}
                accessibilityLabel="全部允许"
              >
                <Text style={styles.link}>全部允许</Text>
              </Pressable>
            </View>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function AskBody({
  pending,
  submitting,
  onDecision,
}: {
  pending: HitlPending;
  submitting: boolean;
  onDecision: (decisions: HitlDecision[], policy?: HitlPolicy) => void;
}) {
  const [answers, setAnswers] = useState<AskAnswer[]>(() =>
    emptyAskAnswers(pending.questions),
  );

  useEffect(() => {
    setAnswers(emptyAskAnswers(pending.questions));
  }, [pending.pendingId, pending.questions]);

  const setAnswer = (
    index: number,
    question: AskQuestion,
    label: string,
  ) => {
    setAnswers((previous) =>
      previous.map((answer, itemIndex) => {
        if (itemIndex !== index) {
          return answer;
        }
        if (label === ASK_OTHER) {
          const picked = answer.picked.includes(ASK_OTHER)
            ? answer.picked.filter((value) => value !== ASK_OTHER)
            : [...answer.picked, ASK_OTHER];
          return { ...answer, picked };
        }
        if (question.multi_select) {
          const picked = answer.picked.filter((value) => value !== ASK_OTHER);
          return {
            ...answer,
            picked: picked.includes(label)
              ? picked.filter((value) => value !== label)
              : [...picked, label],
          };
        }
        return { ...answer, picked: [label] };
      }),
    );
  };

  const setOther = (index: number, text: string) => {
    setAnswers((previous) =>
      previous.map((answer, itemIndex) =>
        itemIndex === index ? { ...answer, other: text } : answer,
      ),
    );
  };

  const answered = allQuestionsAnswered(pending.questions, answers);
  const submit = () => {
    if (!answered || submitting) {
      return;
    }
    onDecision(
      buildRespondDecisions(
        pending.actions,
        composeAskMessage(pending.questions, answers),
      ),
    );
  };

  return (
    <>
      <ScrollView style={styles.questionsScroll} nestedScrollEnabled>
        {pending.questions.map((question, index) => {
          const answer = answers[index] ?? { picked: [], other: "" };
          const options = question.options ?? [];
          const openEnded = options.length === 0;
          const showOther = openEnded || answer.picked.includes(ASK_OTHER);
          return (
            <View key={`${question.question}-${index}`} style={styles.question}>
              <Text style={styles.questionText}>
                {index + 1}.{" "}
                {question.header ? `${question.header} · ` : ""}
                {question.question}
              </Text>
              {options.length > 0 ? (
                <View style={styles.options}>
                  {options.map((option) => {
                    const selected = answer.picked.includes(option.label);
                    return (
                      <Pressable
                        key={option.label}
                        disabled={submitting}
                        onPress={() => setAnswer(index, question, option.label)}
                        style={[styles.option, selected ? styles.optionActive : null]}
                        accessibilityLabel={option.label}
                      >
                        <Text
                          style={[
                            styles.optionLabel,
                            selected ? styles.optionLabelActive : null,
                          ]}
                        >
                          {option.label}
                        </Text>
                        {option.description ? (
                          <Text style={styles.optionDesc} numberOfLines={2}>
                            {option.description}
                          </Text>
                        ) : null}
                      </Pressable>
                    );
                  })}
                  <Pressable
                    disabled={submitting}
                    onPress={() => setAnswer(index, question, ASK_OTHER)}
                    style={[
                      styles.option,
                      answer.picked.includes(ASK_OTHER)
                        ? styles.optionActive
                        : null,
                    ]}
                    accessibilityLabel="其他"
                  >
                    <Text
                      style={[
                        styles.optionLabel,
                        answer.picked.includes(ASK_OTHER)
                          ? styles.optionLabelActive
                          : null,
                      ]}
                    >
                      其他…
                    </Text>
                  </Pressable>
                </View>
              ) : null}
              {showOther ? (
                <TextInput
                  style={styles.otherInput}
                  value={answer.other}
                  onChangeText={(text) => setOther(index, text)}
                  placeholder="输入你的回答"
                  placeholderTextColor={color.faint}
                  editable={!submitting}
                  multiline
                />
              ) : null}
            </View>
          );
        })}
      </ScrollView>
      <View style={styles.actionsRow}>
        <Pressable
          disabled={submitting}
          onPress={() =>
            onDecision(buildRespondDecisions(pending.actions, SKIP_MESSAGE))
          }
          style={[styles.button, styles.secondaryButton]}
          accessibilityLabel="跳过"
        >
          <Text style={styles.secondaryText}>跳过</Text>
        </Pressable>
        <Pressable
          disabled={submitting || !answered}
          onPress={submit}
          style={[
            styles.button,
            styles.primaryButton,
            submitting || !answered ? styles.disabled : null,
          ]}
          accessibilityLabel="提交回答"
        >
          <Text style={styles.primaryText}>
            {submitting ? "提交中…" : "提交"}
          </Text>
        </Pressable>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  dock: {
    marginHorizontal: 12,
    marginBottom: 8,
    padding: 12,
    borderRadius: radius.card,
    backgroundColor: color.warningSoft,
  },
  header: { flexDirection: "row", alignItems: "center", gap: 6 },
  title: { flex: 1, fontSize: 13, fontWeight: "600", color: color.warning },
  meta: { fontSize: 11, color: color.muted },
  summary: { marginTop: 6, fontSize: 13, lineHeight: 19, color: color.ink },
  detailScroll: {
    marginTop: 8,
    maxHeight: 120,
    borderRadius: radius.control,
    backgroundColor: color.surface,
  },
  detailText: {
    padding: 8,
    fontSize: 11,
    lineHeight: 16,
    color: color.inkSecondary,
    fontFamily: "monospace",
  },
  actionsRow: {
    marginTop: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  button: {
    flex: 1,
    height: 36,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryButton: { backgroundColor: color.teal },
  secondaryButton: {
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  disabled: { opacity: 0.45 },
  primaryText: { fontSize: 13, fontWeight: "600", color: color.white },
  secondaryText: { fontSize: 13, color: color.ink },
  policyRow: {
    marginTop: 8,
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
  },
  link: { fontSize: 12, color: color.teal },
  questionsScroll: { marginTop: 6, maxHeight: 280 },
  question: { paddingVertical: 4 },
  questionText: { fontSize: 13, lineHeight: 19, color: color.ink },
  options: {
    marginTop: 6,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  option: {
    minWidth: 44,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.surface,
  },
  optionActive: {
    borderColor: color.teal,
    backgroundColor: color.tealSoft,
  },
  optionLabel: { fontSize: 12, color: color.ink },
  optionLabelActive: { color: color.teal, fontWeight: "600" },
  optionDesc: { marginTop: 2, fontSize: 10, color: color.muted },
  otherInput: {
    marginTop: 6,
    minHeight: 38,
    maxHeight: 96,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.control,
    backgroundColor: color.surface,
    fontSize: 13,
    color: color.ink,
  },
  error: { marginTop: 8, fontSize: 12, color: color.danger },
});
