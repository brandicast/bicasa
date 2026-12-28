# Third-Party Notices

Bicasa (`v0.3.2`) incorporates or redistributes the following third-party software components, runtime libraries, and open-source crates. Each component remains the property of its respective copyright holder(s) and is licensed under the terms noted below.

---

## 1. Bundled Microsoft Redistributable Binaries

### Microsoft DirectML (`DirectML.dll`)
- **Version**: `1.15.4+241025-1615.1.dml-1.15.fac7597`
- **Copyright**: © Microsoft Corporation. All rights reserved.
- **License**: Microsoft Redistributable Software License (via `ort-sys` / Microsoft.AI.DirectML)
- **Notes**: Distributed solely as part of the Bicasa application for DirectML GPU acceleration on Windows. Must not be separated or redistributed standalone outside the application.

### Microsoft Visual C++ 2015–2022 Redistributable (App-local CRT DLLs)
- **Files**: `msvcp140.dll`, `msvcp140_1.dll`, `vcruntime140.dll`, `vcruntime140_1.dll` (x64)
- **Copyright**: © Microsoft Corporation. All rights reserved.
- **License**: Microsoft Visual Studio Redistributable Terms
- **Notes**: Deployed app-locally alongside `bicasa.exe` to ensure startup on clean Windows 10/11 systems without requiring a separate VC++ Redistributable installation. These binaries are required by the statically linked ONNX Runtime C++ engine.

---

## 2. Optional AI Model Weights (NOT Bundled)

### InsightFace (`buffalo_l` / `buffalo_sc` v0.7)
- **Source**: https://github.com/deepinsight/insightface/releases/tag/v0.7
- **Bundled with Installer**: **No.** Model weights are NOT included in the Bicasa installer or repository.
- **How Obtained**: Downloaded on demand only after explicit user confirmation via an in-app license notice dialog, over HTTPS with host allowlisting and pinned SHA-256 verification.
- **License**: Upstream InsightFace pretrained model weights are made available for **non-commercial research and personal use purposes only**. Commercial use is strictly prohibited without separate licensing from the upstream rights holders.

---

## 3. Notable Runtime Libraries & Special License Obligations

### ONNX Runtime & `ort` Bindings
- **`ort` / `ort-sys`** `2.0.0-rc.15` — `MIT OR Apache-2.0` — https://github.com/pykeio/ort
- **Microsoft ONNX Runtime** (statically linked via `ort-sys`) — `MIT` — https://github.com/microsoft/onnxruntime
  - © Microsoft Corporation. Licensed under the MIT License.

### `webpki-roots` (Mozilla Root Certificates)
- **Version**: `1.0.12`
- **License**: `CDLA-Permissive-2.0` (Community Data License Agreement – Permissive, Version 2.0)
- **Source**: https://github.com/rustls/webpki-roots

### Cryptography & TLS Stack
- **`rustls`** `0.23.49` — `Apache-2.0 OR ISC OR MIT` — https://github.com/rustls/rustls
- **`rustls-webpki`** `0.103.17` — `ISC` — https://github.com/rustls/webpki
- **`aws-lc-rs`** `1.20.0` — `ISC AND (Apache-2.0 OR ISC)` — https://github.com/aws/aws-lc-rs
- **`aws-lc-sys`** `0.48.0` — `ISC AND (Apache-2.0 OR ISC) AND Apache-2.0 AND MIT AND BSD-3-Clause AND (Apache-2.0 OR ISC OR MIT) AND (Apache-2.0 OR ISC OR MIT-0)` — https://github.com/aws/aws-lc-rs
- **`ring`** `0.17.14` — `Apache-2.0 AND ISC` — https://github.com/briansmith/ring
  - Note: OpenSSL/BoringSSL/AWS-LC/ring portions carry ISC/BSD-3-Clause attribution notices included in their respective upstream repositories.

### Google `libwebp` (`libwebp-sys` / `webp`)
- **`webp`** `0.3.1` — `MIT OR Apache-2.0` — https://github.com/jaredforth/webp.git
- **`libwebp-sys`** `0.9.6` — `MIT` (Rust bindings) — https://github.com/NoXF/libwebp-sys
- **Google `libwebp` C library** — `BSD-3-Clause` with WebM Additional IP Rights Grant (Patents) — https://chromium.googlesource.com/webm/libwebp/
  - © Google Inc. All rights reserved. Redistribution and use in source and binary forms, with or without modification, are permitted provided that the BSD-3-Clause conditions are met.

### MPL-2.0 Weak-Copyleft Crates (Source Availability Notice)
The following unmodified Rust crates are licensed under the **Mozilla Public License Version 2.0 (MPL-2.0)**. Their complete source code is available at the upstream repositories listed below (full license text: https://www.mozilla.org/en-US/MPL/2.0/):
- **`option-ext`** `0.2.0` — `MPL-2.0` — https://github.com/soc/option-ext.git
- **`cssparser`** `0.38.0` — `MPL-2.0` — https://github.com/servo/rust-cssparser
- **`cssparser-macros`** `0.7.1` — `MPL-2.0` — https://github.com/servo/rust-cssparser
- **`selectors`** `0.41.0` — `MPL-2.0` — https://github.com/servo/stylo
- **`dtoa-short`** `0.3.5` — `MPL-2.0` — https://github.com/upsuper/dtoa-short

### Other Permissive Non-MIT/Apache Crates & Frontend Packages
- **`kamadak-exif`** `0.5.5` — `BSD-2-Clause` — https://github.com/kamadak/exif-rs
- **`brotli`** `9.1.6` — `BSD-3-Clause AND MIT` — https://github.com/dropbox/rust-brotli
- **`lucide-react`** `0.548.0` — `ISC` — https://github.com/lucide-icons/lucide
- **Unicode Data Crates** (e.g., `unicode-ident`, `icu_*`) — `Unicode-3.0`

---

## 4. Major MIT / Apache-2.0 Dependencies

### Rust Backend Crates
| Crate | Version | License | Repository |
|---|---|---|---|
| `tauri` | `2.13.1` | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/tauri |
| `tauri-plugin-dialog` | `2.9.0` | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/plugins-workspace |
| `tauri-plugin-single-instance` | `2.5.5` | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/plugins-workspace |
| `rusqlite` (bundled SQLite — Public Domain) | `0.32.1` | `MIT` | https://github.com/rusqlite/rusqlite |
| `tokio` | `1.55.0` | `MIT` | https://github.com/tokio-rs/tokio |
| `rayon` | `1.12.0` | `MIT OR Apache-2.0` | https://github.com/rayon-rs/rayon |
| `image` | `0.25.10` | `MIT OR Apache-2.0` | https://github.com/image-rs/image |
| `fast_image_resize` | `5.5.0` | `MIT OR Apache-2.0` | https://github.com/cykooz/fast_image_resize |
| `reqwest` | `0.12.28` | `MIT OR Apache-2.0` | https://github.com/seanmonstar/reqwest |
| `zip` | `2.6.1` | `MIT` | https://github.com/zip-rs/zip2.git |
| `sha1` / `sha2` | `0.10.7` / `0.10.9` | `MIT OR Apache-2.0` | https://github.com/RustCrypto/hashes |
| `chrono` | `0.4.46` | `MIT OR Apache-2.0` | https://github.com/chronotope/chrono |
| `dirs` | `7.0.0` | `MIT OR Apache-2.0` | https://codeberg.org/dirs/dirs-rs |
| `arboard` | `3.7.0` | `MIT OR Apache-2.0` | https://github.com/1Password/arboard |
| `drag` | `2.2.0` | `Apache-2.0 OR MIT` | — |
| `windows-sys` | `0.61.2` | `MIT OR Apache-2.0` | https://github.com/microsoft/windows-rs |

### Frontend Packages (`package.json`)
| Package | Version | License |
|---|---|---|
| `react` / `react-dom` | `19.2.0` | `MIT` |
| `@tauri-apps/api` / `@tauri-apps/plugin-dialog` | `^2.9.0` | `Apache-2.0 OR MIT` |
| `@radix-ui/react-*` | `^1.1`–`^1.3` | `MIT` |
| `@tanstack/react-virtual` | `^3.13.12` | `MIT` |
| `zustand` | `^5.0.8` | `MIT` |
| `clsx` | `^2.1.1` | `MIT` |
| `tailwind-merge` | `^3.3.1` | `MIT` |
| `tailwindcss` | `^4.1.14` | `MIT` |
| `lucide-react` | `^0.548.0` | `ISC` |

---

## 5. Standard Permissive License Summaries

### MIT License
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, subject to the inclusion of the copyright notice and this permission notice. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.

### ISC License
Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES.

### BSD-2-Clause / BSD-3-Clause
Redistribution and use in source and binary forms, with or without modification, are permitted provided that copyright notices and disclaimers are retained, and (for BSD-3-Clause) the names of copyright holders/contributors are not used to endorse or promote derived products without prior written permission.

### Apache License 2.0
Licensed under the Apache License, Version 2.0. You may obtain a copy of the License at https://www.apache.org/licenses/LICENSE-2.0.

### CDLA-Permissive-2.0
Licensed under the Community Data License Agreement – Permissive, Version 2.0. Full text: https://cdla.dev/permissive-2-0/.
