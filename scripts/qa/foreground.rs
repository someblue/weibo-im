// Compiled only into the disposable L2 archive. EOF and unexpected input stop the host.
fn show_requested(input: impl std::io::BufRead) -> bool {
    matches!(input.lines().next(), Some(Ok(line)) if line == "show")
}

#[test]
fn foreground_requires_an_explicit_request() {
    for input in ["", "\n", "stop\nshow\n", "show user\n", "SHOW\n"] {
        assert!(!show_requested(input.as_bytes()));
    }
    assert!(show_requested("show\n".as_bytes()));
}
