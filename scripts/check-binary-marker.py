#!/usr/bin/env python3
"""Prove which build a binary is by looking inside it.

The normal, emergency held and manual calls builds are distinguishable. The
proof is the bytes themselves, not the command line that produced them: the
status carries an exact stamp ("uno-calls-build=normal-enabled",
"uno-calls-build=hold" or "uno-calls-build=calls_on")
that is serialised to the page, so the compiler cannot drop it.

Both halves are required. A run where the expected stamp is missing fails, so a
check that is looking for the wrong string cannot pass by finding nothing, and a
run where the forbidden stamp is present fails.
"""

import argparse
import pathlib
import sys


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--file", required=True)
    parser.add_argument("--present", required=True, help="the stamp this build must carry")
    parser.add_argument("--absent", required=True, help="the stamp this build must not carry")
    args = parser.parse_args()

    path = pathlib.Path(args.file)
    if not path.is_file():
        print("no binary at " + str(path), file=sys.stderr)
        return 1
    blob = path.read_bytes()
    has_present = args.present.encode() in blob
    has_absent = args.absent.encode() in blob
    print("{file}: {present}={has_present} {absent}={has_absent}".format(
        file=path, present=args.present, absent=args.absent,
        has_present="yes" if has_present else "no",
        has_absent="yes" if has_absent else "no"))
    if not has_present:
        print("the binary does not carry {p}: this check is looking for the wrong "
              "string, or the build did not happen".format(p=args.present), file=sys.stderr)
        return 1
    if has_absent:
        print("the binary carries {a}, which this build must not".format(a=args.absent), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
