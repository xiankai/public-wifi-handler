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

if (url === "--top-up-inbox") {
  const { readInboxOptions, topUpSpare } = require("./lib/inbox");
  finish(topUpSpare(readInboxOptions(process.env, process.env.ANNOYING_WIFI_RECIPE_DIR || "")), ({ state }) => {
    console.log(JSON.stringify({ inbox: state }));
    process.exit(0);
  });
} else {
  const { runPortal, readOptions } = require("./lib/run");
  finish(runPortal(url, readOptions()), ({ exitCode, result }) => {
    console.log(JSON.stringify(result));
    process.exit(exitCode);
  });
}
