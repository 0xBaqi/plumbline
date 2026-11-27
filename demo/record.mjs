// Records the Plumbline demo against the live site. Usage: node record.mjs [--rehearsal]
// Rehearsal uses tiny amounts and a 3-minute deadline so a failed take's USDC can be reclaimed.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { SITE, W, H, SCALE, loadKey, roleContext, cap, click, type, glide, confirmed, sleep } from "./lib.mjs";

const REHEARSAL = process.argv.includes("--rehearsal");
const OUT = path.resolve(REHEARSAL ? "out-rehearsal" : "out");
const DIR = path.dirname(new URL(import.meta.url).pathname);
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const client = loadKey(process.env.CLIENT_KEY || `${process.env.HOME}/.config/solana/id.json`);
const contractor = loadKey(`${DIR}/keys/contractor.json`);
const inspector = loadKey(`${DIR}/keys/inspector.json`);
const GOOD = `${DIR}/evidence/m1-foundation-blockwork-to-dpc.jpg`;
const WRONG = GOOD; // reusing last stage's photo is the realistic shortcut
const AMOUNTS = REHEARSAL ? ["0.3", "0.2", "0.1"] : ["4", "3", "3"];

const browser = await chromium.launch();
const clips = []; // { file, trim } in play order
let jobUrl = "";

async function clip(ctx, name, fn) {
  const page = await ctx.newPage();
  const t0 = Date.now();
  let trim = 0;
  page.ready = () => { trim = (Date.now() - t0) / 1000; };
  try {
    await fn(page);
  } finally {
    const v = page.video();
    await page.close();
    const file = path.join(OUT, `${String(clips.length).padStart(2, "0")}-${name}.webm`);
    await v.saveAs(file);
    clips.push({ file, trim });
    console.log("clip", name, "trim", trim.toFixed(2));
  }
}

async function open(page, hash) {
  await page.goto(`${SITE}/#/${hash}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  page.ready();
}

// ---- title cards --------------------------------------------------------------
const cardCtx = await browser.newContext({
  viewport: { width: W, height: H }, deviceScaleFactor: SCALE,
  recordVideo: { dir: OUT, size: { width: 1920, height: 1080 } },
});
const cardHtml = fs.readFileSync(`${DIR}/card.html`, "utf8");
async function card(name, html, secs) {
  await clip(cardCtx, `card-${name}`, async (page) => {
    await page.setContent(cardHtml.replace("<!--BODY-->", html), { waitUntil: "load" });
    await page.waitForTimeout(400);
    page.ready();
    await page.waitForTimeout(secs * 1000);
  });
}

const clientCtx = await roleContext(browser, client, "Client · pays", OUT);
const contractorCtx = await roleContext(browser, contractor, "Contractor · builds", OUT);
const inspectorCtx = await roleContext(browser, inspector, "Inspector · verifies", OUT);

try {
  await card("intro", `
    <div class="mark">⊤</div>
    <h1>Plumbline</h1>
    <p class="lead">Pay for building work only when it checks true.</p>
    <p class="sub">Milestone escrow for construction · Solana devnet</p>`, 4.5);

  await card("problem", `
    <p class="kicker">The problem</p>
    <h2>A client abroad pays a Lagos builder in stages,<br>and has no way to see the work.</h2>
    <p class="sub">Stage payments go out on a photo and a phone call. Disputes start after the money is gone.</p>`, 7);

  await card("how", `
    <p class="kicker">How Plumbline works</p>
    <ol>
      <li><b>Client</b> locks USDC per stage in an on-chain escrow.</li>
      <li><b>Contractor</b> submits site evidence. Its SHA-256 fingerprint goes on-chain.</li>
      <li><b>AI check</b> compares the evidence with the stage's scope. Advisory only.</li>
      <li><b>Independent inspector</b> approves or rejects. Only then can money move, and only to the contractor.</li>
    </ol>`, 9);

  // 1. Client creates and funds the job.
  await clip(clientCtx, "client-create", async (page) => {
    await open(page, "");
    await cap(page, "The client connects a wallet and starts a job.", 1800);
    await click(page, page.getByRole("button", { name: "+ Create a job" }).first());
    await page.getByRole("heading", { name: "New job" }).waitFor();
    await cap(page, "Three stages, each with its own scope, the bill of quantities the work is judged against.", 600);
    await type(page, page.getByPlaceholder("e.g. Ikorodu, Lagos"), "Ikeja, Lagos");
    await cap(page, "Two other parties: the contractor who gets paid, and an independent inspector.", 300);
    await page.getByPlaceholder("Wallet that gets paid").fill(contractor.publicKey.toBase58());
    await page.waitForTimeout(500);
    await page.getByPlaceholder("Independent engineer who verifies the work").fill(inspector.publicKey.toBase58());
    await page.waitForTimeout(700);
    const amts = page.locator("input.amt");
    for (let i = 0; i < 3; i++) await type(page, amts.nth(i), AMOUNTS[i], 60);
    if (REHEARSAL) {
      await page.locator("summary", { hasText: "Advanced" }).click();
      await page.locator("details input[type=number]").nth(1).fill("0.002"); // ~3 minutes
    }
    await glide(page, page.locator("p.total"), 380);
    await cap(page, "Create the job on Solana.", 600);
    await click(page, page.getByRole("button", { name: "Create job" }));
    await confirmed(page, "Creating job");
    await page.waitForURL(/#\/job\//);
    jobUrl = page.url().split("#/")[1];
    console.log("JOB", jobUrl);
    fs.writeFileSync(path.join(OUT, "job.txt"), jobUrl);
    await page.waitForTimeout(1500);
    await cap(page, "Then lock the full amount in escrow. No one, including Plumbline, can withdraw it at will.", 1500);
    await click(page, page.getByRole("button", { name: "Fund escrow" }));
    await confirmed(page, "Funding escrow");
    await page.waitForTimeout(1200);
    await cap(page, `${AMOUNTS.reduce((a, b) => a + Number(b), 0)} USDC now sits in a vault owned by the program.`, 3000);
  });

  // 2. Contractor submits evidence for stage 1 and runs the AI check.
  await clip(contractorCtx, "contractor-submit", async (page) => {
    await open(page, jobUrl);
    await cap(page, "The contractor finishes the foundation and uploads a site photo.", 1500);
    const m1 = page.locator("li.step").nth(0);
    await glide(page, m1, 120);
    await m1.locator("input[type=file]").setInputFiles(GOOD);
    await page.waitForTimeout(900);
    await cap(page, "The photo is fingerprinted in the browser. Only its SHA-256 hash goes on-chain.", 1800);
    await click(page, m1.getByRole("button", { name: "Submit evidence" }));
    await confirmed(page, "Submitting evidence");
    await page.waitForTimeout(1200);
  });

  // 3. Inspector reviews with the AI check and approves.
  await clip(inspectorCtx, "inspector-approve", async (page) => {
    await open(page, jobUrl);
    const m1 = page.locator("li.step").nth(0);
    await glide(page, m1, 110);
    await cap(page, "The inspector reviews it. An AI check compares the photo with the stage's scope.", 1200);
    await click(page, m1.getByRole("button", { name: /Run AI evidence check/ }));
    await m1.getByText("AI evidence check").first().waitFor();
    await m1.getByText(/Evidence (supports|doesn't|does not)|Unclear|confidence/).first().waitFor({ timeout: 60000 });
    await page.waitForTimeout(800);
    await glide(page, m1.getByText("AI evidence check").first(), 140);
    await cap(page, "It also re-hashes the stored file and confirms it matches the fingerprint on-chain.", 4500);
    await cap(page, "The AI is advisory. The inspector, a registered engineer, makes the call.", 1500);
    await click(page, m1.getByRole("button", { name: "Approve work" }));
    await confirmed(page, "Approving work");
    await page.waitForTimeout(1500);
  });

  // 4. Client signs off; contractor releases the payment.
  await clip(clientCtx, "client-signoff", async (page) => {
    await open(page, jobUrl);
    const m1 = page.locator("li.step").nth(0);
    await glide(page, m1, 110);
    await cap(page, "The client signs off. If they stay silent, it pays out after the 48-hour review window anyway.", 1500);
    await click(page, m1.getByRole("button", { name: "Sign off" }));
    await confirmed(page, "Signing off");
    await page.waitForTimeout(1200);
  });

  await clip(contractorCtx, "contractor-release", async (page) => {
    await open(page, jobUrl);
    const m1 = page.locator("li.step").nth(0);
    await glide(page, m1, 110);
    await cap(page, "Conditions met. Anyone can trigger the payout, and it can only go to the contractor.", 1500);
    await click(page, m1.getByRole("button", { name: /^Release / }));
    await confirmed(page, "Releasing payment");
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
    await page.waitForTimeout(1200);
    await cap(page, `Stage 1 paid: ${AMOUNTS[0]} USDC to the contractor, the rest still locked.`, 3200);
  });

  // 5. Wrong-stage evidence gets flagged and rejected.
  await clip(contractorCtx, "contractor-wrong", async (page) => {
    await open(page, jobUrl);
    const m2 = page.locator("li.step").nth(1);
    await glide(page, m2, 120);
    await cap(page, "Now the contractor claims stage 2, blockwork to lintel, by reusing the foundation photo.", 1500);
    await m2.locator("input[type=file]").setInputFiles(WRONG);
    await page.waitForTimeout(700);
    await click(page, m2.getByRole("button", { name: "Submit evidence" }));
    await confirmed(page, "Submitting evidence");
    await page.waitForTimeout(1000);
  });

  await clip(inspectorCtx, "inspector-reject", async (page) => {
    await open(page, jobUrl);
    const m2 = page.locator("li.step").nth(1);
    await glide(page, m2, 110);
    await click(page, m2.getByRole("button", { name: /Run AI evidence check/ }));
    await m2.getByText(/confidence/).first().waitFor({ timeout: 60000 });
    await page.waitForTimeout(800);
    await glide(page, m2.getByText("AI evidence check").first(), 140);
    await cap(page, "The check flags it: the photo shows an earlier stage than the one being claimed.", 5000);
    await cap(page, "The inspector rejects it. The money stays locked until real evidence arrives.", 1200);
    await click(page, m2.getByRole("button", { name: "Reject" }));
    await confirmed(page, "Rejecting work");
    await page.waitForTimeout(2000);
  });

  await card("blink", `
    <p class="kicker">Payouts as a Solana Blink</p>
    <div class="split">
      <img src="data:image/png;base64,${fs.readFileSync(`${DIR}/evidence/blink.png`).toString("base64")}">
      <p>Once a stage is approved, the payout is a shareable link. Anyone can open it in any Blink-aware wallet
      and trigger the release, and the program only ever pays the contractor.</p>
    </div>`, 7);

  await card("outro", `
    <h1>Plumbline</h1>
    <p class="lead">Pay for building work only when it checks true.</p>
    <p class="sub mono">Program 3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo · Solana devnet</p>
    <p class="sub">plumbline.baronal.xyz · github.com/0xBaqi/plumbline</p>
    <p class="fine">Recorded on devnet with scripted test wallets. Site photos are illustrative.<br>Built by Baqi, Baronal Labs, Lagos.</p>`, 6);
} finally {
  for (const c of [clientCtx, contractorCtx, inspectorCtx, cardCtx]) await c.close().catch(() => {});
  await browser.close();
  fs.writeFileSync(path.join(OUT, "clips.json"), JSON.stringify(clips, null, 2));
}
