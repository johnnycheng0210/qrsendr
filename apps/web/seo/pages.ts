/**
 * Search landing pages: one per search intent. Each becomes /<slug>/index.html
 * (static HTML, readable without JavaScript) at build time. Keep claims true:
 * these pages describe exactly what the app does.
 */

export const SITE_NAME = "QRsendr";

export interface SeoPage {
  slug: string;
  title: string;
  description: string;
  h1: string;
  intro: string;
  /** [bold lead, rest of sentence] */
  steps: [string, string][];
  points: [string, string][];
  /** [question, answer] */
  faq: [string, string][];
}

const common = {
  privacy: "Your files never touch our servers. They go straight from one device to the other over your Wi‑Fi, encrypted in transit. No account, no tracking.",
};

export const pages: SeoPage[] = [
  {
    slug: "airdrop-for-windows",
    title: "AirDrop for Windows: send photos from iPhone to PC | QRsendr",
    description:
      "An AirDrop alternative for Windows. Send photos, videos and files from your iPhone to your PC by scanning a QR code. Free, no app, no cable, nothing uploaded.",
    h1: "AirDrop for Windows, without the app",
    intro:
      "AirDrop only works between Apple devices. QRsendr gives you the same quick, wireless transfer between an iPhone and a Windows PC, right in the browser: scan a code and your photos arrive on your PC over Wi‑Fi.",
    steps: [
      ["Open QRsendr on your Windows PC", "in Chrome or Edge. A QR code appears."],
      ["Scan the code with your iPhone's Camera", "and tap the link. No app to install."],
      ["Pick photos, videos or files", "then accept them on your PC. They save to Downloads or a folder you choose."],
    ],
    points: [
      ["Works like AirDrop", "Nearby, wireless, and fast, because it never leaves your network."],
      ["Original quality", "QRsendr never compresses your files. Big 4K videos are fine."],
      ["Both ways", "Send files from your PC to your iPhone too."],
      ["Private", common.privacy],
    ],
    faq: [
      ["Is this the real AirDrop?", "No. AirDrop is Apple's and only works between Apple devices. QRsendr is an independent web app that does the same job between an iPhone and a Windows PC."],
      ["Do I need to install anything?", "No. It runs in your browser on both devices. Open the page on your PC and scan the code with your iPhone's Camera app."],
      ["Do both devices need to be on the same Wi‑Fi?", "Yes, for the fastest, direct transfer. Guest Wi‑Fi that isolates devices can block it; your phone's hotspot works instead."],
      ["Why do my HEIC photos arrive as JPEG?", "That's iPhone's photo picker converting them for compatibility. Use “Files” in QRsendr, or Settings › Camera › Formats › Most Compatible, to avoid conversion."],
    ],
  },
  {
    slug: "iphone-to-pc",
    title: "Transfer photos from iPhone to PC without a cable | QRsendr",
    description:
      "Move photos and videos from your iPhone to your Windows PC wirelessly. Scan a QR code, pick your photos, done. Free, original quality, nothing uploaded.",
    h1: "Transfer photos from iPhone to PC, wirelessly",
    intro:
      "No cable, no iTunes, no cloud upload. QRsendr moves photos and videos from your iPhone straight to your PC over your Wi‑Fi. Open it on your PC, scan the code, pick your photos.",
    steps: [
      ["Open QRsendr on your PC", "A QR code appears."],
      ["Scan it with your iPhone's Camera", "and tap the link."],
      ["Choose photos & videos", "and accept them on your PC."],
    ],
    points: [
      ["Fast", "Files go directly over your local network, not through the internet."],
      ["Any size", "Long 4K videos included. If Wi‑Fi drops, the transfer picks up where it stopped."],
      ["Organised", "Save into a folder you choose, or to Downloads."],
      ["Private", common.privacy],
    ],
    faq: [
      ["Do I need iCloud or iTunes?", "No. QRsendr sends files directly from your iPhone to your PC. Nothing is uploaded to iCloud or any other cloud."],
      ["Can I send many photos at once?", "Yes. Select as many as you like; large selections are sent in parts automatically."],
      ["What if my phone locks during a big transfer?", "Unlock it and keep QRsendr open: the transfer continues from where it stopped."],
      ["Does it work on Mac too?", "Yes. Open QRsendr in Chrome, Edge or Firefox on any computer."],
    ],
  },
  {
    slug: "android-to-pc",
    title: "Send photos from Android to PC wirelessly | QRsendr",
    description:
      "Transfer photos, videos and files from your Android phone to your PC without a cable or app. Scan a QR code and send over Wi‑Fi. Free and private.",
    h1: "Send photos from Android to PC, no cable",
    intro:
      "QRsendr moves photos, videos and files from your Android phone to your PC over Wi‑Fi. Nothing to install: open it on your PC, scan the code with your phone, pick your files.",
    steps: [
      ["Open QRsendr on your PC", "A QR code appears."],
      ["Scan it with your Android camera", "or Google Lens, and open the link in Chrome."],
      ["Pick photos or files", "and accept them on your PC."],
    ],
    points: [
      ["No app", "Works in Chrome on your phone and any browser on your PC."],
      ["Original quality", "Files arrive exactly as they are on your phone."],
      ["Both ways", "Send from your PC to your phone too."],
      ["Private", common.privacy],
    ],
    faq: [
      ["Is it like Nearby Share or Quick Share?", "Similar idea, but it works with any PC browser, with nothing to install on either side."],
      ["Does it use my mobile data?", "No, when both devices are on the same Wi‑Fi the files go directly between them."],
      ["Is there a file size limit?", "No fixed limit. Large videos work, and transfers resume if the connection drops."],
    ],
  },
  {
    slug: "pc-to-iphone",
    title: "Send files from PC to iPhone wirelessly | QRsendr",
    description:
      "Send photos, videos and documents from your PC to your iPhone or Android phone over Wi‑Fi. Drag files onto the page, scan, done. Free, no app.",
    h1: "Send files from your PC to your iPhone",
    intro:
      "Drop files onto QRsendr on your PC and they appear on your phone. Save them to Photos or Files from there. Works with iPhone and Android, nothing to install.",
    steps: [
      ["Open QRsendr on your PC and scan the code", "with your phone."],
      ["Drop files onto the page", "or click “Send files”."],
      ["Accept on your phone", "then save to Photos or Files."],
    ],
    points: [
      ["Drag and drop", "Drop files anywhere on the page to send them."],
      ["Straight to Photos", "On iPhone, save photos and videos to Photos in one step."],
      ["Private", common.privacy],
    ],
    faq: [
      ["Where do the files go on my iPhone?", "QRsendr opens the share sheet so you can “Save Images” to Photos or “Save to Files”."],
      ["Can I send documents, not just photos?", "Yes, any file type."],
    ],
  },
];
