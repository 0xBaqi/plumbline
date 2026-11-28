// Recording helpers: a scripted Wallet Standard wallet, on-page captions and a visible cursor.
import { Keypair, VersionedTransaction } from "@solana/web3.js";
import fs from "node:fs";

export const SITE = process.env.SITE || "https://plumbline.baronal.xyz";
export const W = 1280, H = 720, SCALE = 1.5; // Playwright records at the CSS-viewport size (DPR ignored); assemble.mjs crops and upscales to 1080p

export function loadKey(path) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path, "utf8"))));
}

/** Browser context whose pages see one wallet ("Demo wallet") holding `kp`, already selected. */
export async function roleContext(browser, kp, role, videoDir) {
  const ctx = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: SCALE,
    recordVideo: { dir: videoDir, size: { width: W, height: H } },
    colorScheme: "dark",
  });
  await ctx.exposeBinding("__demoSign", async (_src, b64list) =>
    b64list.map((b64) => {
      const tx = VersionedTransaction.deserialize(Buffer.from(b64, "base64"));
      tx.sign([kp]);
      return Buffer.from(tx.serialize()).toString("base64");
    })
  );
  await ctx.addInitScript(
    ({ address, pk, role }) => {
      try { localStorage.setItem("walletName", JSON.stringify("Demo wallet")); } catch {}
      const b64 = (u8) => btoa(String.fromCharCode(...u8));
      const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const account = {
        address,
        publicKey: new Uint8Array(pk),
        chains: ["solana:devnet"],
        features: ["solana:signTransaction"],
      };
      const icon =
        "data:image/svg+xml;base64," +
        btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#f2a541"/><path d="M9 9h14M16 9v13M12 22l4 4 4-4" stroke="#14161c" stroke-width="3" fill="none"/></svg>');
      const wallet = {
        version: "1.0.0",
        name: "Demo wallet",
        icon,
        chains: ["solana:devnet"],
        get accounts() { return [account]; },
        features: {
          "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
          "standard:disconnect": { version: "1.0.0", disconnect: async () => {} },
          "standard:events": { version: "1.0.0", on: () => () => {} },
          "solana:signTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy", 0],
            signTransaction: async (...inputs) => {
              const out = await window.__demoSign(inputs.map((i) => b64(i.transaction)));
              return out.map((s) => ({ signedTransaction: unb64(s) }));
            },
          },
        },
      };
      const cb = ({ register }) => register(wallet);
      try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: cb })); } catch {}
      window.addEventListener("wallet-standard:app-ready", ({ detail }) => cb(detail));

      // Caption bar, role badge and cursor dot, drawn on top of the real app.
      const mount = () => {
        if (document.getElementById("__cap")) return;
        const st = document.createElement("style");
        st.textContent = `
          #__cap{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);max-width:1000px;z-index:2147483646;
            background:rgba(10,11,15,.92);color:#f4f1ea;font:500 22px/1.35 system-ui,sans-serif;padding:14px 22px;
            border-radius:12px;border:1px solid #2c2f38;box-shadow:0 8px 30px rgba(0,0,0,.5);text-align:center;transition:opacity .3s}
          #__cap:empty{opacity:0}
          #__role{position:fixed;left:24px;top:84px;z-index:2147483646;font:700 14px/1 system-ui,sans-serif;letter-spacing:.08em;
            text-transform:uppercase;color:#14161c;background:#f2a541;padding:9px 13px;border-radius:999px}
          #__cur{position:fixed;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;z-index:2147483647;pointer-events:none;
            background:rgba(242,165,65,.35);border:2px solid #f2a541;transition:transform .12s;left:-50px;top:-50px}
          #__cur.down{transform:scale(.7);background:rgba(242,165,65,.7)}`;
        document.head.appendChild(st);
        const cap = document.createElement("div"); cap.id = "__cap";
        cap.textContent = sessionStorage.getItem("__cap") || "";
        const r = document.createElement("div"); r.id = "__role"; r.textContent = role;
        const cur = document.createElement("div"); cur.id = "__cur";
        document.body.append(cap, r, cur);
        addEventListener("mousemove", (e) => { cur.style.left = e.clientX + "px"; cur.style.top = e.clientY + "px"; }, true);
        addEventListener("mousedown", () => cur.classList.add("down"), true);
        addEventListener("mouseup", () => cur.classList.remove("down"), true);
      };
      if (document.readyState === "loading") addEventListener("DOMContentLoaded", mount); else mount();
      window.__setCap = (t) => { sessionStorage.setItem("__cap", t); const c = document.getElementById("__cap"); if (c) c.textContent = t; };
    },
    { address: kp.publicKey.toBase58(), pk: Array.from(kp.publicKey.toBytes()), role }
  );
  return ctx;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function cap(page, text, hold = 0) {
  await page.evaluate((t) => window.__setCap?.(t), text);
  if (hold) await page.waitForTimeout(hold);
}

/** Move the visible cursor to an element, then click it. */
export async function click(page, loc, pause = 350) {
  await loc.scrollIntoViewIfNeeded();
  const b = await loc.boundingBox();
  if (b) await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 22 });
  await page.waitForTimeout(pause);
  await loc.click();
}

export async function type(page, loc, text, delay = 28) {
  await click(page, loc, 150);
  await loc.fill("");
  await loc.pressSequentially(text, { delay });
}

/** Smoothly scroll so `loc` sits near the top third of the screen. */
export async function glide(page, loc, offset = 160) {
  const y = await loc.evaluate((el, off) => el.getBoundingClientRect().top + window.scrollY - off, offset);
  await page.evaluate(async (target) => {
    const start = window.scrollY, d = target - start, n = 40;
    for (let i = 1; i <= n; i++) { window.scrollTo(0, start + d * (1 - Math.pow(1 - i / n, 3))); await new Promise((r) => setTimeout(r, 16)); }
  }, y);
  await page.waitForTimeout(300);
}

/** Wait for the app's success toast for an action, failing loudly on an error toast. */
export async function confirmed(page, label, timeout = 90000) {
  const ok = page.locator(".toast", { hasText: `${label} confirmed` });
  const bad = page.locator(".toast.err");
  const r = await Promise.race([
    ok.waitFor({ timeout }).then(() => "ok"),
    bad.waitFor({ timeout }).then(async () => "err: " + (await bad.innerText())),
  ]);
  if (r !== "ok") throw new Error(`${label} failed: ${r}`);
}
