import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_WEB_URL, LOCAL_URLS, SETTING_NAMES, accountSettings } from "./settings.js";

const local = { aceUrl: "http://localhost:3000" };
const deployed = {
  aceUrl: "https://api.example.com",
  webUrl: "https://app.example.com",
  emailFrom: "ACE <ace@example.com>",
  awsRegion: "us-east-1",
};

test("with nothing set, a local server has sign up closed, the local web and the log for emails", () => {
  assert.deepEqual(accountSettings(local), { signUpOpen: false, webUrl: DEFAULT_WEB_URL, email: null, google: null });
  assert.deepEqual(accountSettings({ ...local, signUp: "", webUrl: "", emailFrom: "", awsRegion: "", googleClientId: "" }), {
    signUpOpen: false,
    webUrl: "http://localhost:5173",
    email: null,
    google: null,
  });
});

test("sign up opens only with the word open; any other value stops the server", () => {
  assert.equal((accountSettings({ ...local, signUp: "open" }) as { signUpOpen: boolean }).signUpOpen, true);
  for (const signUp of ["true", "Open", "1", "closed"]) {
    assert.deepEqual(accountSettings({ ...local, signUp }), { problem: 'ACE_SIGN_UP must be "open", or not set.' });
  }
});

test("the web address is an http or https origin, kept with no slash at the end", () => {
  const webUrl = (text: string) => (accountSettings({ ...local, webUrl: text }) as { webUrl: string }).webUrl;
  assert.equal(webUrl("http://localhost:15173/"), "http://localhost:15173");
  assert.equal(webUrl("https://app.example.com//"), "https://app.example.com");
  assert.equal(webUrl("HTTPS://App.Example.com:443"), "https://app.example.com");
  assert.equal(webUrl("http://[::1]:5173"), "http://[::1]:5173");
});

test("a web address the URL parser refuses, or that is more than an origin, stops the server", () => {
  const malformed = ["http://:", "https://[broken", "https://example.com:99999", "app.example.com"];
  const notAnOrigin = [
    "https://app.example.com/ace",
    "ftp://app.example.com",
    "https://app.example.com?x=1",
    "https://app.example.com/#here",
    "https://ana:secret@app.example.com",
  ];
  for (const webUrl of [...malformed, ...notAnOrigin]) {
    assert.deepEqual(accountSettings({ ...local, webUrl }), {
      problem: "ACE_WEB_URL must be the address of the web, like https://app.example.com.",
    });
  }
});

test("a deployed server sends through SES from its sender, in its region", () => {
  assert.deepEqual(accountSettings(deployed), {
    signUpOpen: false,
    webUrl: "https://app.example.com",
    email: { from: "ACE <ace@example.com>", region: "us-east-1" },
    google: null,
  });
});

test("Google sign-in is on with a client id alone: it needs no secret", () => {
  const google = (googleClientId?: string) => (accountSettings({ ...deployed, googleClientId }) as { google: unknown }).google;
  assert.deepEqual(google("1-abc.apps.googleusercontent.com"), { clientId: "1-abc.apps.googleusercontent.com" });
  assert.deepEqual(google(" 1-abc.apps.googleusercontent.com\n"), { clientId: "1-abc.apps.googleusercontent.com" });
  assert.equal(google("  "), null);
  assert.equal(google(undefined), null);
});

test("on HTTPS the server does not start without the web address, the sender and the region", () => {
  assert.deepEqual(accountSettings({ aceUrl: "https://api.example.com" }), {
    problem: "On HTTPS the server sends its emails: set ACE_WEB_URL, EMAIL_FROM and AWS_REGION (they are missing).",
  });
  assert.deepEqual(accountSettings({ ...deployed, emailFrom: "" }), {
    problem: "On HTTPS the server sends its emails: set EMAIL_FROM (it is missing).",
  });
  assert.deepEqual(accountSettings({ ...deployed, webUrl: undefined, awsRegion: undefined }), {
    problem: "On HTTPS the server sends its emails: set ACE_WEB_URL and AWS_REGION (they are missing).",
  });
});

test("a sender needs a region, also on a local server", () => {
  assert.deepEqual(accountSettings({ ...local, emailFrom: "ace@example.com" }), {
    problem: "EMAIL_FROM needs AWS_REGION, the region of its SES identity.",
  });
});

const edition = { aceUrl: "http://127.0.0.1:3000", localEdition: true };

test("the local edition takes 127.0.0.1 or localhost with a port, and has no sign up, no sender and no Google", () => {
  for (const [aceUrl, webUrl] of [["http://127.0.0.1:3000", "http://127.0.0.1:5173"], ["http://localhost:4000", "http://localhost:15173/"]]) {
    assert.deepEqual(accountSettings({ aceUrl, webUrl, localEdition: true }), {
      signUpOpen: false,
      webUrl: webUrl!.replace(/\/$/, ""),
      email: null,
      google: null,
      localEdition: true,
    });
  }
});

test("with no web address, the local edition's web is 127.0.0.1:5173; the default of the other servers does not change", () => {
  for (const webUrl of [undefined, ""]) {
    assert.deepEqual(accountSettings({ ...edition, webUrl }), {
      signUpOpen: false, webUrl: "http://127.0.0.1:5173", email: null, google: null, localEdition: true,
    });
  }
  assert.equal(LOCAL_URLS.webUrl, "http://127.0.0.1:5173");
  assert.equal(DEFAULT_WEB_URL, "http://localhost:5173");
});

test("the local edition does not start with HTTPS, another host or no port, and says which setting to set to what", () => {
  const refused = ["https://127.0.0.1:3000", "http://192.168.1.20:3000", "http://ace.example.com:3000", "http://[::1]:3000", "http://127.0.0.1", "http://localhost"];
  for (const address of refused) {
    assert.deepEqual(accountSettings({ ...edition, aceUrl: address }), {
      problem: "Invalid ACE_URL. Set it to http://127.0.0.1:3000, then run ./start.sh again.",
    }, address);
    assert.deepEqual(accountSettings({ ...edition, webUrl: address }), {
      problem: "Invalid ACE_WEB_URL. Set it to http://127.0.0.1:5173, then run ./start.sh again.",
    }, address);
  }
  assert.deepEqual(accountSettings({ ...edition, webUrl: "http://127.0.0.1:5173/ace" }), {
    problem: `Invalid ${SETTING_NAMES.webUrl}. Set it to ${LOCAL_URLS.webUrl}, then run ./start.sh again.`,
  });
});

test("with the local edition off, the same values give what they give today", () => {
  assert.deepEqual(accountSettings({ ...edition, localEdition: false }), accountSettings({ aceUrl: edition.aceUrl }));
  assert.deepEqual(accountSettings({ aceUrl: "https://api.example.com", localEdition: false }), {
    problem: "On HTTPS the server sends its emails: set ACE_WEB_URL, EMAIL_FROM and AWS_REGION (they are missing).",
  });
});
