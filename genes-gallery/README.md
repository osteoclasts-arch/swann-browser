# Emergent Browser — Community Gene Gallery

Ready-to-import `.gene.json` bundles (`emergent-gene-v1`) designed for **Emergent Browser**. Every Gene runs inside an opaque `null`-origin `<iframe sandbox="allow-scripts">`, uses React-only code with zero external imports, and adapts automatically to Liquid Glass & Tier 2 themes via CSS custom properties.

## Available Genes

| File | Name | Kind | Slot | Risk | Description |
| :--- | :--- | :--- | :--- | :---: | :--- |
| [`pomodoro-focus-bar.gene.json`](./pomodoro-focus-bar.gene.json) | **Pomodoro Focus Bar** | `ui` | `bottom-bar` | `0` | Compact 25/5 Pomodoro timer bar with persisted completed-session counter and `EmergentBus` events (`pomodoro:started`, `pomodoro:completed`). |
| [`reading-progress-web.gene.json`](./reading-progress-web.gene.json) | **Reading Progress Bar** | `web`, `ui` | `bottom-bar` | `1` | Live Web Gene that injects a smooth Liquid Glass reading progress indicator at the top of every webpage, paired with an active-page status strip. |
| [`tab-word-counter.gene.json`](./tab-word-counter.gene.json) | **Tab Word Counter** | `ui` | `right-rail` | `0` | Live reading-stats card showing word count, character count, estimated reading time (200 WPM), and interactive element count for the active tab. |

## How to Import a Gene

1. Open **Emergent Browser** and click **Studio** in the top bar.
2. Open the **Import Gene** panel and select (or paste) any `.gene.json` file from this folder.
3. Review the **Static Security Audit** summary (`auditGeneBundle`) and click **Import**.
4. Your Gene compiles via `esbuild`, commits a snapshot to your local **Git Time Machine**, and hot-mounts immediately.

## Contribute Your Own Gene

Want to share a Gene with the community? Follow the checklist in [`../CONTRIBUTING.md`](../CONTRIBUTING.md#submitting-a-new-gene-to-genes-gallery) and open a Pull Request!
