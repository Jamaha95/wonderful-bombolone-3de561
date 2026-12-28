import {readFileSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
import bundle from '../lib/packed.mjs';
assert(/^[a-f0-9]{64}$/.test(bundle.proof));
assert(bundle.envelope.length>10000);
assert.deepEqual(readdirSync('public').sort(),['_headers','intake.html','access.js','cover.webp','index.html','licence.txt','manrope.woff2','mark.svg','wordmark.svg'].sort());
assert(readFileSync('public/index.html','utf8').includes('Website access'));
console.log('Public holding page and sealed private assets verified.');
