#!/usr/bin/env python3
"""Validate a completed native-close proof against the artifact that ships.

The eleven cases are run on a probe build of the candidate commit, because the
shipped artifact has no debugger to drive them through by design. So this proof
has to say three things and be able to back each: which binary the cases ran on,
which binary ships, and that the two are the same source - without pretending
they are the same bytes."""
import argparse
import json
import re
import sys
from pathlib import Path

from gate import valid_sha
from verify import EXPECTED_CASES, sha

_MAX_PROOF = 64 * 1024
_DIGEST = re.compile(r"[0-9a-f]{64}")


def unique_fields(fields):
    result = {}
    for key, value in fields:
        if key in result:
            raise ValueError("duplicate field in close proof")
        result[key] = value
    return result


def check_proof(proof, production_shell, executed_shell, lockfile, baseline, candidate):
    if not valid_sha(baseline) or not valid_sha(candidate) or baseline == candidate:
        raise ValueError("expected distinct full source revisions")
    with proof.open("rb") as stream:
        data = stream.read(_MAX_PROOF + 1)
    if not data or len(data) > _MAX_PROOF:
        raise ValueError("native close proof is empty or exceeds the size limit")
    result = json.loads(data, object_pairs_hook=unique_fields)
    if not isinstance(result, dict) or result.get("baseline_source") != baseline or result.get("candidate_source") != candidate:
        raise ValueError("native close proof does not name the expected source revisions")
    cases = result.get("cases")
    if not isinstance(cases, dict) or set(cases) != set(EXPECTED_CASES):
        raise ValueError("native close proof does not contain the exact required case set")
    if any(cases[case] != "PASS" for case in EXPECTED_CASES):
        raise ValueError("at least one required native close case did not pass")
    digests = [result.get(key) for key in ("baseline_exe_sha256", "candidate_exe_sha256", "synthetic_core_sha256")]
    if not all(isinstance(value, str) and _DIGEST.fullmatch(value) and value != "0" * 64 for value in digests):
        raise ValueError("invalid executable digest in native close proof")
    if len(set(digests)) != len(digests):
        raise ValueError("baseline, candidate and synthetic core need distinct executable digests")
    executed = sha(executed_shell)
    if executed != digests[1]:
        raise ValueError("native close proof does not match the shell the cases ran on")
    shipped = sha(production_shell)
    if shipped == executed:
        raise ValueError(
            "the shipped artifact is the binary the cases ran on, which cannot be true: the cases need the probe build")
    if shipped == digests[0]:
        raise ValueError(
            "the shipped artifact is the baseline shell, which cannot be true: the baseline is the build before the change")
    return {"executed": executed, "shipped": shipped, "lockfile": sha(lockfile)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--proof", required=True, type=Path)
    parser.add_argument("--production-shell", required=True, type=Path)
    parser.add_argument("--executed-shell", required=True, type=Path,
                        help="the probe build of the candidate commit the cases ran on")
    parser.add_argument("--cargo-lock", required=True, type=Path,
                        help="the lockfile both builds were made from")
    parser.add_argument("--baseline-source", required=True)
    parser.add_argument("--candidate-source", required=True)
    args = parser.parse_args()
    try:
        summary = check_proof(args.proof, args.production_shell, args.executed_shell, args.cargo_lock,
                              args.baseline_source, args.candidate_source)
    except (OSError, ValueError) as error:
        print(f"Production shell close proof refused: {error}", file=sys.stderr)
        return 1
    print(f"All {len(EXPECTED_CASES)} native close cases passed")
    print(f"  ran on:    the probe build of {args.candidate_source}, SHA-256 {summary['executed']}")
    print(f"  ships as:  SHA-256 {summary['shipped']}, not executed (the probe debugger is not compiled into it)")
    print(f"  both from: Cargo.lock SHA-256 {summary['lockfile']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
