#!/usr/bin/env node

function finish(promise, onResult) {
  promise.then(onResult).catch((error) => {
    console.error(error && error.stack ? error.stack : String(error));
    process.exit(1);
  });
}

const url = process.argv[2];
if (!url) {
  console.error("missing captive portal URL");
  process.exit(64);
}

if (url === "--choose-window-step") {
  const { chooseWindowStep, stepLine } = require("./lib/window");
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", () => {
    let page;
    try {
      page = JSON.parse(input);
    } catch {
      console.log(stepLine({ action: "none", reason: "The sign-in window's controls could not be read." }));
      process.exit(0);
    }
    console.log(stepLine(chooseWindowStep(page)));
    process.exit(0);
  });
} else if (url === "--top-up-inbox") {
  const { readInboxOptions, topUpSpare } = require("./lib/inbox");
  finish(topUpSpare(readInboxOptions(process.env, process.env.PUBLIC_WIFI_RECIPE_DIR || "")), ({ state }) => {
    console.log(JSON.stringify({ inbox: state }));
    process.exit(0);
  });
} else if (url === "--sync") {
  const { readSyncOptions, syncData } = require("./lib/sync");
  console.log(JSON.stringify(syncData(readSyncOptions())));
  process.exit(0);
} else {
  const { runPortal, readOptions } = require("./lib/run");
  finish(runPortal(url, readOptions()), ({ exitCode, result }) => {
    console.log(JSON.stringify(result));
    process.exit(exitCode);
  });
}
