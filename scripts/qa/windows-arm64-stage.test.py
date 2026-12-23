"""macOS only. Use a private shell copy with synthetic pins and no guest or network."""
import hashlib
from pathlib import Path
import subprocess
import tempfile
import unittest


ASSET = 'Weibo-IM-Windows-arm64.exe'
NAMES = b"""./runtime/launcher.cjs
./runtime/node.exe
./runtime/server/.next/BUILD_ID
./weibo-im.exe
./runtime/server/.next
./runtime/server
./runtime
"""
STUB = r"""#!/bin/bash
set -eu
case "$0" in
  */tar)
    [[ $fault != archive ]] || exit 1
    exec /usr/bin/tar "$@" ;;
  */7zz)
    mkdir -p payload/runtime/server/.next
    touch payload/weibo-im.exe payload/runtime/{launcher.cjs,node.exe,server/.next/BUILD_ID}
    [[ $fault != extract ]] || exit 1
    if [[ $fault == payload ]]; then mv payload "$HOME/preserved"; ln -s "$HOME/preserved" payload; fi
    if [[ $fault == asset ]]; then mv "$asset" "$HOME/preserved"; cp "$HOME/preserved" "$asset"; fi
    [[ $mode == verify ]] || exit 0 ;;
  */prlctl)
    [[ $mode != verify ]] || exit 90
    if [[ $1 == status ]]; then echo 'VM running'; exit 0; fi
    input=$(cat)
    if [[ $input == *"\$mode = 'selftest'"* ]]; then
      printf 'REJECT public-parent\r\nPASS fixture-removed\r\n'
      case $fault in
        missing) exit 0 ;;
        duplicate) echo QA_OK ;;
        stop) echo 'STOP synthetic-fixture' ;;
      esac
      printf 'QA_OK\r\n'
      [[ $fault != nonzero ]] || exit 1
      if [[ $fault == trailing ]]; then echo 'PASS fixture-removed'; fi
      exit 0
    fi
    printf '%s\r\n' '{"downloads":"shared","documents":"shared","backup":"shared"}' '{"cpu":12,"apps":0}'
    if [[ $input == *"\$mode = 'preflight'"* ]]; then
      [[ $fault != preflight ]] || exit 1
      if [[ $fault == preflight-duplicate ]]; then echo QA_OK; fi
      if [[ $fault == preflight-stop ]]; then echo 'STOP fresh-guest-required'; fi
      printf 'QA_OK\r\n'; exit 0
    fi
    [[ $input == *"\$mode = 'prepare'"* && $fault != transfer ]] || exit 1
    if [[ $fault == prepare-duplicate ]]; then echo QA_OK; fi
    if [[ $fault == prepare-stop ]]; then echo 'STOP prepare'; fi
    echo QA_OK ;;
esac
for root in "$HOME"/Downloads/weibo-qa.*; do
  case $fault in
    directory|link)
      mv "$root" "$HOME/owned"
      mkdir "$HOME/other"
      echo keep > "$HOME/other/$asset"
      echo keep > "$HOME/other/payload.tar"
      if [[ $fault == link ]]; then ln -s "$HOME/other" "$root"; else mv "$HOME/other" "$root"; fi ;;
    extra) echo keep > "$root/.extra" ;;
    nested) echo keep > "$root/payload/runtime/.extra" ;;
    symlink) ln -s "$HOME" "$root/payload/runtime/alias" ;;
    replace) mv "$root/payload.tar" "$HOME/original"; cp "$HOME/original" "$root/payload.tar" ;;
  esac
done
"""


class StageTest(unittest.TestCase):
    def run_case(self, mode, fault):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as temp:
            home = Path(temp)
            downloads = home / 'Downloads'
            downloads.mkdir()
            (home / ASSET).write_bytes(b'bad' if fault == 'digest' else b'fixture')
            script = Path(__file__).with_name('windows-arm64.sh').read_text()
            script = script.replace('3c77de05ff7e9824181abeb31b0375849ed6ecbe62de7d6e89d25d0fa5792799',
                                    hashlib.sha256(b'fixture').hexdigest())
            script = script.replace('69d4ed51f971a46611c9e8a5a2fd147bb55c8762f5954c5e14da07e063f535c0',
                                    hashlib.sha256(NAMES).hexdigest())
            (home / 'qa.sh').write_text(script)
            (home / 'windows-arm64-paths.ps1').touch()
            (home / 'windows-arm64-selftest.ps1').touch()
            for tool in ('prlctl', '7zz', 'tar'):
                (home / tool).write_text(STUB)
                (home / tool).chmod(0o700)
            args = ['/bin/bash', 'qa.sh', mode] + ([] if mode == 'selftest' else ['.'])
            result = subprocess.run(args, cwd=temp, capture_output=True,
                                    env=dict(HOME=temp, PATH=temp + ':/usr/bin:/bin',
                                             mode=mode, fault=fault, asset=ASSET))
            entries = list(downloads.iterdir())
            if mode == 'selftest' or fault == 'ok' or fault.startswith('preflight'):
                self.assertEqual(entries, [])
            else:
                self.assertEqual(len(entries), 1, 'unexpected cleanup')
                root = entries[0]
                if fault in ('directory', 'link'):
                    self.assertEqual(root.is_symlink(), fault == 'link')
                    self.assertEqual((root / ASSET).read_text(), 'keep\n')
                    self.assertEqual((root / 'payload.tar').read_text(), 'keep\n')
                    root = home / 'owned'
                if fault in ('extra', 'nested'):
                    target = root if fault == 'extra' else root / 'payload/runtime'
                    self.assertEqual((target / '.extra').read_text(), 'keep\n')
                if fault == 'symlink':
                    self.assertTrue((root / 'payload/runtime/alias').is_symlink())
                if fault == 'replace':
                    self.assertEqual((root / 'payload.tar').read_bytes(), (home / 'original').read_bytes())
                if fault == 'payload':
                    self.assertTrue((root / 'payload').is_symlink())
                self.assertEqual((root / ASSET).read_bytes(), (home / ASSET).read_bytes())
                if fault != 'digest':
                    self.assertTrue((root / 'payload/weibo-im.exe').is_file())
            self.assertEqual(result.returncode == 0, fault == 'ok', result.stderr)
            lines = result.stdout.splitlines()
            self.assertEqual(lines.count(b'QA_OK'), int(mode != 'verify' and fault == 'ok'))
            if mode == 'selftest' and fault == 'ok':
                self.assertEqual(lines, [b'REJECT public-parent', b'PASS fixture-removed', b'QA_OK'])
            if mode == 'prepare' and fault == 'ok':
                self.assertEqual(lines.count(b'{"cpu":12,"apps":0}'), 2)
                self.assertEqual(lines[-1], b'QA_OK')
            if fault.endswith('stop'):
                self.assertTrue(any(line.startswith(b'STOP ') for line in lines))

    def test_receipts(self):
        for fault in ('ok', 'missing', 'duplicate', 'stop', 'nonzero', 'trailing'):
            with self.subTest(fault=fault):
                self.run_case('selftest', fault)
        for phase in ('preflight', 'prepare'):
            for fault in ('duplicate', 'stop'):
                with self.subTest(phase=phase, fault=fault):
                    self.run_case('prepare', phase + '-' + fault)

    def test_stage(self):
        for mode in ('verify', 'prepare'):
            cases = ['ok', 'directory', 'link', 'extra', 'nested', 'symlink', 'extract',
                     'digest', 'payload', 'asset', 'archive']
            if mode == 'prepare':
                cases.extend(['preflight', 'transfer', 'replace'])
            for fault in cases:
                with self.subTest(mode=mode, fault=fault):
                    self.run_case(mode, fault)


if __name__ == '__main__':
    unittest.main()
