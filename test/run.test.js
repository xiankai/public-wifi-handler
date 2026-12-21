const test = require("node:test");
const assert = require("node:assert/strict");
const { wi2ConsentUrl } = require("../lib/run");

test("wi2ConsentUrl maps a Wi2 brand landing page to its consent page", () => {
  assert.equal(
    wi2ConsentUrl("https://service.wi2.ne.jp/freewifi/cafe-de-wifi/landing-static.html"),
    "https://service.wi2.ne.jp/freewifi/cafe-de-wifi/index.html",
  );
  assert.equal(wi2ConsentUrl("https://service.wi2.ne.jp/freewifi/other/landing.html?q=1"), "https://service.wi2.ne.jp/freewifi/other/index.html");
  assert.equal(wi2ConsentUrl("https://service.wi2.ne.jp/freewifi/cafe-de-wifi/index.html"), "");
  assert.equal(wi2ConsentUrl("https://example.com/login.html"), "");
  assert.equal(wi2ConsentUrl("not a url"), "");
});
