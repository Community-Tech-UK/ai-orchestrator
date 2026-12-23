// Loaded with --require into every isolated Node process.
//
// The callback form of fs.realpath is written in JavaScript and lstats every
// parent folder from the filesystem root, which the permission model denies, so
// Vite (and Vitest 3) could not load a config inside its own workspace. The
// native form only asks about the path it resolves; it grants nothing extra.
const fs = require('fs');
const { syncBuiltinESMExports } = require('module');

const { native } = fs.realpath;
native.native = native;
fs.realpath = native;
syncBuiltinESMExports();
