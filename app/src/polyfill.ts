// Anchor and web3.js expect Node's Buffer to exist when they load.
import { Buffer } from "buffer";
(globalThis as any).Buffer = Buffer;
