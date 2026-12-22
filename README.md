# AKIRA Github Desktop

A GitHub Desktop-style Git client with a TortoiseSVN-style side-by-side
diff view. Dark theme — base `#101010`, accent `#FF4500`.

## Stack

- [Tauri 2](https://tauri.app) (Rust backend, shells out to the `git` CLI)
- React 18 + TypeScript + Vite
- Zustand for state

## Requirements

- Node.js 18+
- Rust (stable, MSVC toolchain on Windows) + VS C++ Build Tools
- Git on PATH
- WebView2 (preinstalled on Windows 10/11)

## Develop

```sh
npm install
npm run tauri dev
```

## Build

```sh
npm run tauri build
```

## Roadmap

| Phase | Scope |
| ----- | ----- |
| 1 | Scaffold, branding, app shell |
| 2 | Git backend (Rust commands) |
| 3 | Repos: open/clone by URL, prefix/suffix aliases |
| 4 | Changes view: stage/unstage/discard, commit panel |
| 5 | Split diff view (side-by-side) |
| 6 | Branches, push/pull, History tab |
| 7 | Polish: toasts, first-run, packaging (NSIS) |
