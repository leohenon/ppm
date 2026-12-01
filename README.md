# ppm

[![npm](https://img.shields.io/npm/v/pi-ppm?style=flat-square&logo=npm&logoColor=white&label=npm&color=8f561f)](https://www.npmjs.com/package/pi-ppm)

A very minimal Pi Package Manager UI

`pi install`, `pi update`, `pi remove` and the Pi Package Catalog in one command: `/ppm`.

![hero](assets/hero.svg)

## Install

Requires Pi `1.5.2+`.

```sh
pi install npm:pi-ppm
```

Then `/reload` in Pi and run `/ppm`.

## How changes apply

Pi's own package commands do the work, so your settings stay exactly what `pi install` would write. ppm runs them through the `pi` command, so `pi` must be on your `PATH`. Pi reloads automatically once it's idle.

## Manage

Your installed packages, with an update check in the background each time it opens.

`off` means Pi loads nothing from the package. Change that with `pi config`.

`missing` means the package is in your settings but its files are not on disk.

## Discover

Searches the Pi package catalog: every npm package tagged `pi-package`.

To install from git, paste the repository into the search: `https://github.com/owner/repo`, `git:host/owner/repo`, `git@host:owner/repo`, or `ssh://…`. Pi installs any repository, **Pi package or not**.

## Related

Use `/ppm` to get packages, combined with `/config-palette` from [pi-config-palette](https://github.com/leohenon/pi-config-palette) to choose what each one loads
