# yw-xcl

[![Release](https://img.shields.io/github/v/release/n123git/yw-xcl)](../../releases)
[![License: MIT](https://img.shields.io/github/license/n123git/yw-xcl)](LICENSE.md)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org)
[![Downloads](https://img.shields.io/github/downloads/n123git/yw-xcl/total)](../../releases)
[![Issues](https://img.shields.io/github/issues/n123git/yw-xcl)](../../issues)

A zero-dependency reference CLI for working with Yo-kai Watch `.xcl` collision files. It can compress, export, validate, convert, rebuild, and more.

## Specifications

- [XCL format specification](https://ykw-modding.github.io/yo-docs/modding-resources/file-formats/xcl.html)
- [L5CC specification](https://ykw-modding.github.io/yo-docs/modding-resources/file-formats/level5-compressed-container.html)

## Installation

Two builds are available from the [Releases](../../releases) page:

| Build | Use if |
| --- | --- |
| Executable (`yw-xcl.exe`) | You are on Windows and don't have Node.js installed |
| Node.js build | You have Node.js 20 or newer (any OS) |

### Executable (Windows)

1. Download `yw-xcl.exe` from the latest release.
2. Place it in a folder of your choice and add that folder to your `PATH`. (See any online guide for editing `PATH` if you're unsure how)

### Node.js

1. Download and extract the built CLI from the latest release.
2. From the extracted folder, run:

   ```bash
   npm install -g .
   ```

### Verify the install

```bash
yw-xcl -h
```

## Usage

```bash
yw-xcl <command> [options] <input>
```

Run `yw-xcl -h` to list all commands.

## Contributing

Issues and pull requests are welcome.

> [!NOTE]
> If AI is used to assist any contributions, please disclose usage.
> Alternatively, you can create an Issue describing the bug or feature request without disclosure. Although, please review any AI-generated text for accuracy before submitting if possible.

## License

This project is MIT licensed. Future versions of this project will *never* become copyleft or closed source, though they may be relicensed to public domain. Forks may do anything the MIT license permits. See `LICENSE.md`.