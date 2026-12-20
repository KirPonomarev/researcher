# Researcher

A local workspace for journalists checking a claim against documents. Follow a conclusion to a page, inspect a conflicting source, then remove a shared dataset to see which evidence survives.

[**Live demo**](https://kirponomarev.github.io/researcher/?case=shigir#ask/world-record) · [**Mac download**](https://github.com/KirPonomarev/researcher/releases/download/v0.8.0/Researcher-0.8.0-mac-arm64.zip) · [SHA-256](https://github.com/KirPonomarev/researcher/releases/download/v0.8.0/Researcher-0.8.0-mac-arm64.zip.sha256) · [Worked examples](../reports/answers.md) · [Verification report](../reports/verification.json) · [Русский](../README.md)

The [Mac release](https://github.com/KirPonomarev/researcher/releases/tag/v0.8.0) runs on Apple Silicon with macOS 14 or later. It includes Node.js and uses an ad hoc signature. Apple has not notarized the app, so Gatekeeper may block it. You can run from source or use the browser demo.

## One word changes the answer

An editor wants to describe the Shigir Idol as the oldest sculpture in the world. The [Lion Man at Museum Ulm](https://museumulm.de/en/collections/archaeology/) is a much older sculpture carved from mammoth ivory. Adding *wooden* changes the comparison. [Terberger and colleagues](https://doi.org/10.1016/j.quaint.2020.10.025) also qualify the scale of the object.

A defensible headline attributes the claim to the researchers and keeps both conditions. They describe the Shigir Idol as the oldest known **monumental wooden sculpture**. [Inspect the passages behind both answers](../reports/answers.md).

![The Shigir Idol case with a qualified answer and four source links](demo-shigir.png)

The UI and example questions are in Russian. The archaeology case contains editorial notes and links to publications. The ecology case also includes an [open-access paper](../data/artifacts/hoy-2022.pdf). The Northern Terminal archive is fictional.

## Run locally

Use Node.js 22.13 or later and npm. CI runs on Node.js 24.

```sh
git clone https://github.com/KirPonomarev/researcher.git
cd researcher
npm ci --ignore-scripts
npm run research
```

Open the [local workspace](http://127.0.0.1:4182/). Choose **Новое дело** to create a case, add a document and attach a passage to a claim. Each case keeps its own SQLite database, originals and review log in `.researcher/`. The Mac app uses a separate directory under Application Support.

To host the demo locally, run `npm start` and visit [port 4173](http://127.0.0.1:4173/). In the live demo, compare [all materials](https://kirponomarev.github.io/researcher/?case=shigir#ask/world-record) with [wood](https://kirponomarev.github.io/researcher/?case=shigir#ask/wood-record), then open the [dating question](https://kirponomarev.github.io/researcher/?case=shigir#ask/carving-date). Select **Устойчивость** to see how five passages depend on a single measurement series.

## Reproduce the checks

- `npm run check:report` rebuilds the demo, checks [nine inputs](../examples/questions.json) and replays both local studies. The reports cover twelve claims and 42 passage references.
- `npm run study -- shigir` exports Markdown, JSON and a restorable copy of the study under `.researcher/exports/`.
- `RESEARCHER_FFMPEG=ffmpeg npm run verify` runs the full suite with Chrome and FFmpeg. The [workflow](../.github/workflows/pages.yml) publishes only the static build from `main`.

A search hit can appear without a verdict. The built-in reviews use local rules and curated evidence. The editor decides which revisions to accept. Matching the reference report checks reproducibility on these cases. Accuracy on unseen questions remains unmeasured.

[Guide](guide.md) · [Local API](local-runtime.md) · [Tests](quality.md) · [Third-party notices](../THIRD_PARTY_NOTICES.md)
