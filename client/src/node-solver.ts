// Solving ticket puzzles in Node with tools/ziran-ticket (drillx). Browsers will use a
// WebAssembly build instead (86D).
import { execFile } from "child_process";
import { TicketSolver } from "./ziran";

export function nodeSolver(binary = "tools/ziran-ticket/target/release/ziran-ticket"): TicketSolver {
  return (challenge, bits) =>
    new Promise((resolve, reject) => {
      const first = String(Math.floor(Math.random() * 1e12));
      execFile(binary, [Buffer.from(challenge).toString("hex"), String(bits), "1", first], (err, out) => {
        if (err) return reject(err);
        const [n, d] = out.trim().split(" ");
        resolve({ nonce: Buffer.from(n, "hex"), digest: Buffer.from(d, "hex") });
      });
    });
}
