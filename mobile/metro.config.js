const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const punycodePath = require.resolve("punycode/punycode.js");
const previousResolveRequest = config.resolver.resolveRequest;

// markdown-it still `require('punycode')`; Expo Metro blocks Node core modules.
// Point it at the npm polyfill instead.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === "punycode" || moduleName === "node:punycode") {
    return { type: "sourceFile", filePath: punycodePath };
  }
  if (typeof previousResolveRequest === "function") {
    return previousResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
