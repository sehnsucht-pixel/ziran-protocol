# ziran-miner (98A-98J)

Makes Mint's tickets at full speed on a laptop or desktop, many times faster than a browser tab. It only
**solves** the drillx puzzles. The site gives it the puzzle and takes its answers, and your wallet
in the site still signs and sends every ticket. The miner holds no key, needs no SOL and never
talks to the chain (98A).

- It listens on this computer only: `127.0.0.1`, port 47681 (98B).
- It answers only Ziran's own site addresses (`https://ziranprotocol.org`, `www.`, `devnet.`) and
  any address you give it with `--allow-origin`. A page anywhere else gets 403 (98C).
- It answers only requests sent to `127.0.0.1`, `localhost` or `[::1]` on its port, so a page
  that points its own name at this computer (DNS rebinding) can't read it either (120M).
- It makes tickets only. Seats stay in the browser (98D).
- Mint finds it by itself ("Native miner connected · N threads · R tries a second"). If it stops, Mint goes back to
  the browser's workers within seconds (98F).

## Build and run

You need Rust (https://rustup.rs). From the repo's top folder:

```
cargo build --release --manifest-path tools/ziran-miner/Cargo.toml
```

```
tools/ziran-miner/target/release/ziran-miner
```

Then open Mint in a browser **on the same computer** and press "Start making tickets".

Options:

| | |
|---|---|
| `--threads N` | cores to use (default: all but one) |
| `--allow-origin URL` | also answer this site address, e.g. the play site; can be given more than once |
| `--port N` | another port (the site looks only on 47681, so this is for testing) |
| `--quiet` | no status line |

The status line shows tries a second, the puzzle it's on and the tickets it found.

## Playing on the tower (98H)

The play site is at the tower's Tailscale address, port 5173 (`z 'bash deploy/play.sh status'`
prints it), so give the miner that address:

```
tools/ziran-miner/target/release/ziran-miner --allow-origin http://<tower-tailscale-ip>:5173
```

On a Windows laptop, build and run it in **WSL** (the same Linux steps as above). WSL forwards
`127.0.0.1` to Windows, so the browser on Windows reaches it.

## Browsers

- **Chrome / Edge:** the newer versions may ask once whether the site may "access other apps and
  services on this device" (local network access). Allow it. The miner sends the
  `Access-Control-Allow-Private-Network` header these browsers look for.
- **Firefox:** works as is.
- **Safari:** blocks an `https` page from calling `http://127.0.0.1` from some versions on. If
  Mint doesn't show "Native miner connected" in Safari, use another browser. (Not tested here.)
- **Phones:** a phone's browser can't reach a program like this, so phones mine in the browser.

## The endpoints

All replies are JSON.

- `GET /status` → `{miner, version, threads, rate, job, bits, found}`
- `POST /job` with `{challenge: hex64, bits}`: starts a puzzle. Sending the same one again
  keeps it going.
- `GET /solutions?job=J&from=K` → `{job, solutions: [[nonceHex, digestHex]], next}`; 410 once that
  job has been replaced
- `POST /stop`

## Downloads (98I)

The release workflow builds Windows, Mac (Apple and Intel) and Linux binaries when a tag like
`miner-v0.1.0` is pushed and attaches them to that release. It's kept here as `release.yml` for
now (99A): to turn it on, move it to `.github/workflows/miner-release.yml`. The push needs a
GitHub token with the "workflow" permission. Things to know:

- It has not run yet.
- Until it's moved, there are no downloads: build from source as above.
- The binaries aren't code-signed, so Windows SmartScreen and macOS Gatekeeper warn about an
  unknown publisher. On a Mac: right-click → Open the first time.
- On a private repo, Mac build minutes count 10x against GitHub's free allowance.

## Tests

```
cargo test --release --manifest-path tools/ziran-miner/Cargo.toml
```

These check that every ticket it finds is a valid drillx solution at the asked difficulty with
no repeated nonce, that a new puzzle drops the old one's answers, that hex parsing works, and
which requests it answers (the site's, a local tool's, not another site's or a rebinding page's).
