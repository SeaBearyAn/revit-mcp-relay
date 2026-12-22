// Делает из консольного exe (pkg) копию без окна консоли: меняет Subsystem в PE-заголовке на WINDOWS_GUI (2).
// Консольную версию оставляем для отладки (revit-relay-agent-console.exe).
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'dist', 'revit-relay-agent-console.exe');
const dst = path.join(__dirname, '..', 'dist', 'revit-relay-agent.exe');

const buf = fs.readFileSync(src);
const peOffset = buf.readUInt32LE(0x3c);
if (buf.readUInt32LE(peOffset) !== 0x00004550) throw new Error('Это не PE-файл: ' + src);
const subsystemOffset = peOffset + 24 + 68;
buf.writeUInt16LE(2, subsystemOffset);
fs.writeFileSync(dst, buf);
console.log('Готово:', dst);
