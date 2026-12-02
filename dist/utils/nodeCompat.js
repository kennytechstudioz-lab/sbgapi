// Node.js 25+/26+ removed buffer.SlowBuffer, which older transitive deps
// (jsonwebtoken -> jws -> jwa -> buffer-equal-constant-time) access at import time.
const bufModule = require('buffer');
if (!bufModule.SlowBuffer) {
    try {
        bufModule.SlowBuffer = bufModule.Buffer;
    }
    catch (_a) {
        Object.defineProperty(bufModule, 'SlowBuffer', {
            value: bufModule.Buffer,
            writable: true,
            configurable: true,
            enumerable: true,
        });
    }
}
