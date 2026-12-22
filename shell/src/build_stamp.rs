// The build's own stamp: the commit it was built from and the day it was built.
//
// This file is compiled twice on purpose. `build.rs` includes it to work the
// values out at build time, and the crate declares it as a module so the
// arithmetic that turns a Unix day count into a date is covered by `cargo test`
// rather than trusted. A build script's own `#[cfg(test)]` block never runs:
// Cargo compiles it as a build script, not as a test target.

/// Days since 1970-01-01 to a proleptic Gregorian date (year, month, day).
/// Howard Hinnant's civil-from-days algorithm. Written out rather than pulled
/// in as a dependency because a build script's dependency is a dependency of
/// everyone's build.
///
/// `allow(dead_code)`: the crate itself only formats the stamp; this and
/// `utc_today` are what `build.rs` calls, through the same `include!`, and what
/// the tests below cover.
#[allow(dead_code)]
pub fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Today in UTC, as YYYY-MM-DD. `date` is not a program on Windows and a build
/// script that fails there is worse than one that cannot say the day, so the
/// calendar arithmetic happens here instead of shelling out.
#[allow(dead_code)]
pub fn utc_today() -> String {
    let Ok(since_epoch) = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) else {
        return "unknown".to_string();
    };
    let (year, month, day) = civil_from_days((since_epoch.as_secs() / 86_400) as i64);
    format!("{year:04}-{month:02}-{day:02}")
}

/// What a person reads. A build that could determine neither says so rather than
/// guessing: a wrong stamp sends someone to the wrong commit, which is worse
/// than an absent one.
pub fn display(commit: &str, date: &str) -> String {
    let commit = commit.trim();
    let date = date.trim();
    let known = |value: &str| !value.is_empty() && value != "unknown";
    if !known(commit) {
        return "unknown".to_string();
    }
    if !known(date) {
        return commit.to_string();
    }
    format!("{commit} · {date}")
}

#[cfg(test)]
mod tests {
    use super::{civil_from_days, display};

    #[test]
    fn known_days_map_to_their_dates() {
        // The epoch, a leap day, a date after the 2000 leap-year rule, and the
        // day after a year boundary, so a wrong leap rule shows up as a wrong
        // day rather than a plausible one.
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(11_016), (2000, 2, 29));
        assert_eq!(civil_from_days(20_453), (2025, 12, 31));
        assert_eq!(civil_from_days(20_454), (2026, 1, 1));
    }

    #[test]
    fn a_stamp_without_a_commit_says_unknown() {
        assert_eq!(display("unknown", "2026-12-22"), "unknown");
        assert_eq!(display("", ""), "unknown");
        assert_eq!(display("abc123def456", "unknown"), "abc123def456");
        assert_eq!(display("abc123def456", "2026-12-22"), "abc123def456 · 2026-12-22");
    }
}
