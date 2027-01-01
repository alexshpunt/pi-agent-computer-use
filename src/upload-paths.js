import { Transform } from "node:stream";

const COMMAND = Buffer.from("DOM.setFileInputFiles");

/**
 * Passes on the WebSocket messages of agent-browser. In the command that gives files to a page, it translates the paths,
 * because a browser on Windows cannot open a path of WSL or of another computer.
 * @param {(path: string) => Promise<string>} translate
 */
export function uploadPaths(translate) {
  let waiting = Buffer.alloc(0);
  return new Transform({
    async transform(bytes, _encoding, done) {
      try {
        waiting = Buffer.concat([waiting, bytes]);
        for (let size = frameSize(waiting); size > 0 && size <= waiting.length; size = frameSize(waiting)) {
          this.push(await translateFrame(waiting.subarray(0, size), translate));
          waiting = waiting.subarray(size);
        }
        done();
      } catch (error) {
        done(/** @type {Error} */ (error));
      }
    },
  });
}

/** Where the mask of a frame begins. The data follows it. @param {Buffer} frame */
function maskStart(frame) {
  const length = frame[1] & 0x7f;
  return length === 127 ? 10 : length === 126 ? 4 : 2;
}

/** The size of the first frame, or 0 if its head is not complete. Each frame of a client has a mask. @param {Buffer} bytes */
function frameSize(bytes) {
  if (bytes.length < 2 || bytes.length < maskStart(bytes)) return 0;
  const start = maskStart(bytes);
  const length = start === 10 ? Number(bytes.readBigUInt64BE(2)) : start === 4 ? bytes.readUInt16BE(2) : bytes[1] & 0x7f;
  return start + 4 + length;
}

/** @param {Buffer} frame @param {(path: string) => Promise<string>} translate */
async function translateFrame(frame, translate) {
  const start = maskStart(frame);
  const mask = frame.subarray(start, start + 4);
  const data = applyMask(frame.subarray(start + 4), mask);
  if (!data.includes(COMMAND)) return frame;
  const message = JSON.parse(data.toString());
  if (message.method !== String(COMMAND)) return frame;
  // A path that is not of this computer can be one that the browser knows.
  message.params.files = await Promise.all(message.params.files.map((/** @type {string} */ file) => translate(file).catch(() => file)));

  const text = Buffer.from(JSON.stringify(message));
  return Buffer.concat([frame.subarray(0, 1), maskedLength(text.length), mask, applyMask(text, mask)]);
}

/** @param {number} length */
function maskedLength(length) {
  if (length < 126) return Buffer.from([0x80 | length]);
  const bytes = Buffer.alloc(length < 65_536 ? 3 : 9);
  if (bytes.length === 3) bytes.writeUInt16BE(length, 1);
  else bytes.writeBigUInt64BE(BigInt(length), 1);
  bytes[0] = 0x80 | (bytes.length === 3 ? 126 : 127);
  return bytes;
}

/** @param {Buffer} data @param {Buffer} mask */
function applyMask(data, mask) {
  return Buffer.from(data.map((byte, index) => byte ^ mask[index % 4]));
}
