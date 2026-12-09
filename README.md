# Billet Todo

[![Live](https://img.shields.io/website?url=https%3A%2F%2Fbillet-todo.vercel.app&label=live)](https://billet-todo.vercel.app)
![Encryption](https://img.shields.io/badge/encryption-AES--GCM%20256-2f8f4e)
![No build](https://img.shields.io/badge/build-none-lightgrey)

Shared two-list todo (ME / HIM-HER) with a timer per task. The server only stores ciphertext;
the access code never leaves the browser. Lose the code and the data is gone.

## Run

```bash
npm install
npm run dev     # http://localhost:8787 (in-memory store)
```

## Test

```bash
npm test        # model tests + inline script check
npm run smoke   # headless Edge/Chrome end-to-end run
```

## Deploy

```bash
vercel deploy --prod --yes
```

## Docs

Behaviour, sync model, code rotation and limits: [docs/REFERENCE.md](docs/REFERENCE.md).
