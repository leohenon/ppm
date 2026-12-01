# ppm

[![npm](https://img.shields.io/npm/v/pi-ppm?style=flat-square&logo=npm&logoColor=white&label=npm&color=8f561f)](https://www.npmjs.com/package/pi-ppm)

![The /ppm palette in Pi, showing installed packages and available updates](assets/hero.svg)

Browse, install, update, and remove Pi packages without leaving your session.

## Install

Requires Pi `1.5.2+` on your `PATH`.

```sh
pi install npm:pi-ppm
```

In Pi, run `/reload`, then `/ppm`. Press `?` for keys.

## Manage and Discover

- **Manage:** See installed packages and background update checks. `off` means Pi loads nothing from the package (change this with `pi config`); `missing` means its files aren’t on disk.
- **Discover:** Search npm packages tagged `pi-package`, or paste a Git repository URL to install from Git. Pi doesn’t verify that the repository is a Pi package. Only install from sources you trust.

ppm uses Pi’s own package commands. After a change, Pi reloads once idle.

## Related

- [pi-config-palette](https://github.com/leohenon/pi-config-palette) (`/config-palette`): Choose which skills, extensions, tools, and MCP servers Pi loads.
