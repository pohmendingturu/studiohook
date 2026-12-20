# AGENTS.md — StudioHook

Editor desktop Tauri 2 (Rust + React/TypeScript + Vite + CodeMirror 6 + xterm.js) untuk Fedora Workstation GNOME (Wayland & X11).

## Aturan Kerja Hemat Token
- Perubahan kecil dan terarah (surgical changes). Jangan refaktor kode di luar tugas.
- Cari simbol/baris spesifik dengan `rg` sebelum membaca file besar (`App.tsx`, `EditorArea.tsx`, `workspace.rs`, `lsp.rs`).
- Abaikan `node_modules/`, `dist/`, `src-tauri/target/`, dan `.git/`.
- Jangan mengulang baca file yang sudah dibaca dalam sesi yang sama; baca ulang hanya bagian yang diubah.
- Jika hanya merancang atau menganalisis, jangan ubah file dulu.

## Peta File Inti
- Frontend (`src/`): `src/lib/ipc.ts` (kontrak IPC tunggal), `src/App.tsx` (state & orkestrasi), `src/components/EditorArea.tsx` (CodeMirror 6), `src/components/TitleBar.tsx`, `src/components/SideBar.tsx`, `src/components/BottomPanel.tsx` (xterm.js), `src/components/SettingsModal.tsx`, `src/components/RecentProjectsModal.tsx`, `src/styles/tokens.css`.
- Backend (`src-tauri/src/`): `lib.rs` (registrasi command `generate_handler!`), `workspace.rs`, `watcher.rs`, `recent_projects.rs`, `settings.rs`, `git.rs`, `pty.rs`, `lsp.rs`, `tree_sitter_outline.rs`.
- Konfigurasi: `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`.

## Kontrak & Aturan Wajib
- **IPC tunggal:** Semua panggilan `invoke`/`listen` dan wrapper window wajib lewat `src/lib/ipc.ts`. Argumen Rust `snake_case`, TypeScript `camelCase`. Jangan ubah nama command, argumen, bentuk payload/error, atau event tanpa diminta eksplisit.
- **Keamanan & izin:** Jangan ubah `Cargo.toml`, `package.json`, `tauri.conf.json`, `vite.config.ts`, atau `capabilities/default.json` tanpa persetujuan. Pertahankan CSP dan validasi path di dalam `workspace_root` (tolak symlink keluar workspace, traversal, dan path non-UTF-8).
- **Penyimpanan & data pengguna:**
  - Jangan ubah kunci `localStorage` `studiohook.saveMode` (`manual` / `afterDelay`).
  - File config JSON (`settings.json`, `recent_projects.json`, dst.) ditaruh terpisah di `app.path().app_config_dir()` dengan penulisan atomik (`create_new` temp file, `sync_all`, `rename`). Jangan hardcode `/home/...`.
  - **No silent overwrite:** jangan menimpa perubahan lokal pengguna secara diam-diam saat ada konflik eksternal.
- **Frontend (React/TS/CM6/xterm):**
  - Hindari `any`, `dangerouslySetInnerHTML`, dan `transition: all`. Hormati `prefers-reduced-motion` dan kontras WCAG AA (teks >= 13px, `tabular-nums` untuk angka).
  - CodeMirror 6: buat `EditorView` sekali, gunakan `Compartment` untuk tema/bahasa, `view.destroy()` di cleanup.
  - xterm.js: `FitAddon`, `dispose()` di cleanup. Pastikan semua listener/timer aman terhadap `StrictMode`.
- **Backend (Rust/Tauri 2):**
  - Return `Result<T, CommandError>` (`{ code, message }`) dengan pesan aman tanpa membocorkan path internal.
  - Hindari `unwrap()`/`expect()` di jalur produksi dan `unsafe`. Jangan tahan `Mutex` lintas operasi I/O/dialog.
  - Matikan proses anak (PTY/LSP) saat keluar agar tidak orphan.

## Perintah Verifikasi
- Rust (dari `src-tauri/`): `cargo fmt --check`, `cargo check`, `cargo clippy`, `cargo test`
- Frontend (dari root): `npx tsc --noEmit`, `npm run build`
- Repo: `git diff --check`

## Git & Catatan GNOME
- Kerjakan fitur di branch terpisah (`feature/...` atau `fix/...`). Jangan `git add .`, `git reset --hard`, atau `git push --force`.
- Pisahkan commit per fitur secara selektif jika ada diff lama di worktree.
- Uji perilaku jendela, fokus, dialog, dan pintasan Ctrl di Wayland dan X11.