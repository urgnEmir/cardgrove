# Contributing

## Something does not work

Please [open an issue](https://github.com/urgnEmir/cardgrove/issues) and say which version of Obsidian and which system you use. The shortest note that shows the problem helps more than a long description. Ideas are welcome there too.

## Building and testing

You need a current version of Node.js (24 or newer).

```bash
npm install
npm run build      # checks the types and writes main.js
npm test           # unit tests
npm run test:live  # drives hidden copies of Obsidian with mouse and keyboard; needs Linux and an installed Obsidian
```

[`test/vault`](test/vault) is a small vault with invented notes, and the pictures in the README and the guide come from it. To try things out, open it as a vault and put the plugin into it; its note `Start here` tells you what to try.

## Changing something

- Talk about bigger changes in an issue first, so that no work is lost.
- Keep a change as small as it can be, in the style of the code around it.
- Add a check that fails without your change. What can be seen or clicked belongs in `test/live.test.mjs`, everything else in `src/logic.test.ts`.
- Use invented names in tests and pictures.
