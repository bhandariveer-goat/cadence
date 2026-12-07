// A stand-in for the part of Chrome's extension API the panel's bridge uses
// (chrome.tabs), set up before the panel's code loads, so the panel takes it
// for the extension. Each test sets how the Canvas page's script answers.
// Test-only.
window.bridge = { sent: [], answer: null };
window.chrome = {
  runtime: { id: 'testextension', lastError: null, getManifest: () => ({ version: '0.3.0' }) },
  tabs: {
    getCurrent: async () => ({ id: 7 }),
    sendMessage: async (tabId, msg, opts) => {
      window.bridge.sent.push({ tabId, msg, opts });
      return window.bridge.answer ? window.bridge.answer(msg) : undefined;
    }
  }
};
