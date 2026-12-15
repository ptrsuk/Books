# Fonts bundled with the web reader

The reader ships three reading fonts so that they look the same on every
device and work offline. They are installed from npm (Fontsource packages)
and copied into the build. Each is licensed under the
[SIL Open Font License 1.1](https://openfontlicense.org), which allows
bundling and redistribution with software.

| Font | Copyright | Package |
| --- | --- | --- |
| Literata | The Literata Project Authors | `@fontsource-variable/literata` |
| Atkinson Hyperlegible | Braille Institute of America, Inc. | `@fontsource/atkinson-hyperlegible` |
| OpenDyslexic | Abbie Gonzalez | `@fontsource/opendyslexic` |

The full license text is in each package's `LICENSE` file under
`node_modules/` after `npm ci`.
