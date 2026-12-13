#!/usr/bin/env node
// Submit kloner.app sitemap URLs to IndexNow using the key file already hosted at the site root.
import { readdirSync } from "node:fs";

const host = "kloner.app";
const keyFile = readdirSync(new URL("../public/", import.meta.url)).find((name) =>
  /^[a-f0-9]{32}\.txt$/i.test(name),
);
if (!keyFile) {
  console.error("No IndexNow key file found in public/");
  process.exit(1);
}
const key = keyFile.replace(/\.txt$/i, "");

const sitemap = await (await fetch(`https://${host}/sitemap.xml`)).text();
const urlList = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
if (!urlList.length) {
  console.error("No URLs found in sitemap");
  process.exit(1);
}

const response = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "Content-Type": "application/json; charset=utf-8" },
  body: JSON.stringify({
    host,
    key,
    keyLocation: `https://${host}/${keyFile}`,
    urlList,
  }),
});
console.log(`IndexNow: submitted ${urlList.length} URLs, HTTP ${response.status}`);
if (!response.ok && response.status !== 202) process.exit(1);
