#!/usr/bin/env node

const { runPortal, readOptions } = require("./lib/run");

const url = process.argv[2];
if (!url) {
  console.error("missing captive portal URL");
  process.exit(64);
}

runPortal(url, readOptions())
  .then(({ exitCode, result }) => {
    console.log(JSON.stringify(result));
    process.exit(exitCode);
  })
  .catch((error) => {
    console.error(error && error.stack ? error.stack : String(error));
    process.exit(1);
  });
