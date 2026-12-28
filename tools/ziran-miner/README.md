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

## Downloads (98I, 175)

Once published, they're on the repository's
[releases page](https://github.com/sehnsucht-pixel/ziran-protocol/releases). Until then, build it
as above.

| | |
|---|---|
| Windows | `ziran-miner-windows-x64.exe` |
| Mac, Apple chip (M1 and later) | `ziran-miner-mac-arm64.tar.gz` |
| Mac, Intel | `ziran-miner-mac-x64.tar.gz` |
| Linux | `ziran-miner-linux-x64.tar.gz` |

They aren't code-signed, so Windows and Mac warn of an unknown publisher. A warning like that is
worth taking seriously, so first check that the file is the one GitHub built from this source: its
SHA-256 must match its line in the release's `SHA256SUMS.txt`.

**Windows.** In PowerShell, from the folder it's in:

```
Get-FileHash ziran-miner-windows-x64.exe
```

(Capital or small letters don't matter.) Then double-click it. At "Windows protected your PC", choose
**More info**, then **Run anyway**. A window opens and says it's waiting for the site; closing it stops
the miner.

**Mac.** In Terminal, from the folder it's in (with `x64` for an Intel Mac):

```
shasum -a 256 ziran-miner-mac-arm64.tar.gz
```

```
tar -xzf ziran-miner-mac-arm64.tar.gz
```

```
./ziran-miner
```

The first time, macOS refuses it. Go to System Settings > Privacy & Security, choose **Open Anyway**
near the bottom, then run it again. (Not tested here on a Mac.)

**Linux.** `sha256sum ziran-miner-linux-x64.tar.gz`, then the same `tar` and `./ziran-miner` steps.

### Making a release

`.github/workflows/miner-release.yml` builds all four, runs the tests, and tries each packed file with
`try.sh`: it must answer the site, refuse another, and solve a puzzle. Set the version in
`Cargo.toml` (and `Cargo.lock`), push, then push the tag `miner-v` and that version. The files and
their checksums land in a draft release, which only the owner sees until it's published by hand.

## Tests

```
cargo test --release --manifest-path tools/ziran-miner/Cargo.toml
```

These check that every ticket it finds is a valid drillx solution at the asked difficulty with
no repeated nonce, that a new puzzle drops the old one's answers, that hex parsing works, and
which requests it answers (the site's, a local tool's, not another site's or a rebinding page's).
