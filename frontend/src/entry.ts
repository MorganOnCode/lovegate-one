// The hosted live demo (a dev server that relays an owner signer, see
// vite.config.ts) gets the demo console; every other run gets the operator
// console, which signs owner actions with a browser wallet.
declare const __OWNER_RELAY__: boolean;

if (__OWNER_RELAY__) void import("./demo");
else void import("./main");
