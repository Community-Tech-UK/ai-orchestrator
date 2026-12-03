I couldn't save the plan file because file writing is switched off in this session, so the full plan is below. Nothing in the repository was changed.

**The cause:** before a session is saved, the whole conversation is turned into one big piece of text. That text is then wrapped in a small envelope and escaped, which builds a second, even bigger copy. For a 19,000-message thread, those two huge copies can make the app run out of memory and crash. This happens in `serializePayload` (`src/main/session/session-continuity.ts:1424`). The text is then written to disk in a single call (`src/main/session/continuity-recovery-metadata.ts:148,175`).

**The fix:** write exactly the same file contents, but build and write them in small pieces. The file format stays the same, so all the existing code that reads these files keeps working, and normal-sized sessions are saved byte-for-byte as before.

## 1. Steps

1. **Add `src/main/session/continuity-payload-serializer.ts`**, made of pure functions with no Electron imports:
   - `jsonTextPieces(value)` is a generator whose pieces join to exactly `JSON.stringify(value)`:
     - Apply `toJSON` first (for example `Date`).
     - Arrays: yield `[`, then each element separated by `,`. Elements that are `undefined`, a function or a symbol become `null`. Then yield `]`.
     - Plain objects: walk keys in `Object.keys` order and skip values that are `undefined`, a function or a symbol. Each property is `JSON.stringify(key)` + `:` + the value's pieces, with commas only between properties that are written.
     - Everything else (strings, numbers including NaN and Infinity, booleans, null) is one `JSON.stringify(leaf)` piece, so escaping stays identical. A single message's content stays one piece, which is fine.
   - `batchPieces(pieces, targetChars = 1 << 20)` joins whole pieces up to about 1 MiB and **never splits a piece**. This means an emoji's two-part character code is never cut in half.
   - `plainEnvelopeChunks(data)` yields `{"encrypted":false,"data":"`, then for each batch `JSON.stringify(batch).slice(1, -1)`, then `"}`. Escaping batch by batch gives the same result as escaping the whole string, because batches only break between whole pieces.
   - `encryptedEnvelopeChunks(data, encrypt)`: Electron's encryption call only accepts one whole string, so this path still joins the inner text once. It drops the extra escaped copy, and writes the base64 text in slices (`buf.toString('base64', start, end)`, with slice boundaries on multiples of 3 bytes). Leave a code comment noting the remaining one-string limit; encryption is off by default (`encryptOnDisk: false`, `session-continuity.ts:106`).
   - Export `serializeContinuityPayload(data, { encrypt? }): Iterable<string>`.
2. **Make the write helpers take chunks** in `continuity-recovery-metadata.ts`:
   - `writeContinuityPayloadAsyncAtomic(filePath, chunks: Iterable<string>, canCommit?)` does `await fh.write(chunk)` for each chunk, then `sync`. The lock, rename, folder sync and cleanup are unchanged.
   - `writeContinuityPayloadSyncAtomic(filePath, chunks)` does `openSync`, then `writeSync` per chunk, then `fsyncSync` and rename. The cleanup on error is unchanged.
   - Change `SessionContinuityPersistenceOperations.writePayloadAtomic` in `session-continuity-persistence-operations.ts` to the same chunked signature. Don't keep a string version alongside it (the repo rule is no compatibility shims inside the repo).
3. **Rewire `session-continuity.ts`:** `serializePayload` returns `serializeContinuityPayload(data, { encrypt })`. `encrypt` is set only when `encryptOnDisk` is on and encryption is available, keeping the existing lazy `getSafeStorage()` access. The four call sites (`saveStateLocked` at lines 1308 and 1316, `writePayload` at 1343, `shutdown` at 1613–1618) each use the result exactly once. That matters because a generator can only be read once.
4. Run `rg "writeContinuityPayload(Async|Sync)Atomic|writePayloadAtomic" src` and update any remaining callers. Leave `session-repair.ts` alone.
5. Update the test overrides in `session-continuity.spec.ts` (around lines 928, 975 and 1100) to pass `chunks` through.
6. Add the tests listed under How to test.
7. Re-read the diff and confirm the file-length check passes for the new module.

Out of scope: loading still reads the whole file at once. A thread that loaded fine can load again at the same size, so log this as a follow-up ticket rather than a change.

## 2. Files to touch
- **Add:** `src/main/session/continuity-payload-serializer.ts` and `continuity-payload-serializer.spec.ts`
- **Edit:** `src/main/session/continuity-recovery-metadata.ts`
- **Edit:** `src/main/session/session-continuity-persistence-operations.ts`
- **Edit:** `src/main/session/session-continuity.ts`
- **Edit:** `src/main/session/session-continuity.spec.ts`
- **Edit if needed:** `src/main/session/continuity-recovery-metadata.spec.ts`

## 3. How to test
New tests:
- **Same bytes as before:** for fixtures covering a normal session state, unicode, emoji, lone surrogates, quotes, backslashes, control characters, `undefined` and function properties, arrays containing `undefined`, `Date`, NaN and Infinity, empty `{}` and `[]`, and a top level that is an array or a primitive, assert that `[...serializeContinuityPayload(x, {})].join('')` equals `JSON.stringify({encrypted:false,data:JSON.stringify(x)})`.
- **Encrypted output:** with a fake `encrypt`, the result equals the old encrypted output, across several base64 slice boundaries.
- **Chunks stay small:** for about 19,000 entries of about 2 KB each, there is more than one chunk, and no chunk is longer than the target plus the largest single piece. A spy on `JSON.stringify` shows it is never called on the whole state.
- **Round trip through disk:** write with both the async and sync helpers, read back with `readContinuityPayloadReadOnly`, and assert the result equals the original.
- **Manager test** in `session-continuity.spec.ts`: import a large session, call `queueStateSaveAsync`, reload it, and check that the history and metadata match.

Commands:
```bash
npm run test:quiet -- src/main/session/continuity-payload-serializer.spec.ts
npm run test:quiet -- src/main/session/session-continuity.spec.ts src/main/session/continuity-recovery-metadata.spec.ts src/main/session/session-continuity.copilot-account.spec.ts
npx tsc --noEmit
npm run typecheck:spec
npm run lint
npm run check:ts-max-loc
npm run build:main
npm run build:renderer
npm run test:quiet
```
Optional live check in the dev app: restore a thread with thousands of messages, switch provider, and confirm the app stays up and the session reloads.

## 4. Done when
- With encryption off (the default), the whole session is never built as one string while saving. It is written in chunks of about 1 MiB, or one message if that message is bigger. The chunk-size test and the `JSON.stringify` spy prove this.
- For every test fixture, the file contents are identical to the old format, so existing files, the code that reads and repairs them, and the recovery metadata all behave as before.
- A history of about 19,000 messages saves and reloads exactly, through both the normal save (auto-save and provider switch) and the save on shutdown.
- Encrypted saving still round-trips, and its remaining one-string limit is noted in a code comment.
- All the commands above pass, and a follow-up ticket for reading very large files in pieces is listed in the summary.