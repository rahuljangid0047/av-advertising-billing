# AV Advertising — Automatic Client-Wise Pricing & Billing Engine

A complete Automatic Pricing Engine, Client Account & Ledger System, Billing Dashboard, and PDF Invoice Generator connected directly to the Windows `D:\Printing Work` folder monitoring agent.

## Architecture & Workflow

`D:\Printing Work` Detection → Client Identification (`<Client>`) → Event Identification (`<Event>`) → Filename Job Extraction (`Width x Height`, `Material`, `Quantity`) → Rate Master Exact Matching → Automatic Price Calculation → Client Ledger Entry → Real-time Dashboard & PDF Invoice Update.

Both the **Windows folder monitoring agent** (`agent/monitor.js`) and the **Web Server & API** (`server/index.js`) share the exact same SQLite database (`data/av_advertising.db` in WAL mode), with live Server-Sent Events (SSE) pushing detected jobs to the browser immediately.

## Folder Structure Expected in `D:\Printing Work`

```text
D:\Printing Work\
└── <Client Name>\
    └── <Event Name>\
        ├── 2x2_Flex_Qty5.pdf
        ├── 2x2_Flex_Qty5.cdr   (automatically linked without duplicate billing)
        └── 2x3_Flex_Qty4.jpg
```

## Quick Start on Windows

1. Double-click `start-av-billing.bat` (starts the Web Dashboard at `http://localhost:3000` and the `D:\Printing Work` Windows monitoring agent).
2. Or run manually in two terminals:
   ```cmd
   npm start
   npm run monitor
   ```

## Pricing & Verification Rules

- **Exact Matching:** Matches active Rate Master entries by exact Material and `Width × Height`.
- **No Guessing:** Missing rates, duplicate matching rates, or ambiguous/missing size, material, or quantity route to **Rate Verification Required**.
- **Historical Snapshots:** Every billed job stores its applied rate, pricing method, and total amount. Updating or deleting rates in Rate Master never alters past job bills.
- **Multi-Format Deduplication:** Exporting the same design as `.cdr`, `.pdf`, `.jpg`, `.png`, etc., links the extra files to the existing job and prevents duplicate billing.
