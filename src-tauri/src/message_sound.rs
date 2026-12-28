//! Two bounded workers hand off each player once. Neither touches a webview.
//! Logical slots identify cancellations. Only live tickets consume physical capacity.
use std::{
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const LIMIT: usize = 20;
const CHECK: Duration = Duration::from_millis(10);

#[derive(Default)]
struct Ledger {
    page: u32,
    closed: bool,
    logout: bool,
    cutoff: u64,
    serials: [u32; LIMIT],
    reserved: usize,
}

type Shared = Arc<Mutex<Ledger>>;

struct Ticket {
    ledger: Shared,
    page: u32,
    slot: usize,
    serial: u32,
    deadline: Instant,
    expires: u64,
    // Dropping this sender resolves the caller only after release.
    _completion: Box<dyn Send>,
}

impl Ticket {
    fn current(&self) -> bool {
        let state = self.ledger.lock().unwrap();
        !state.closed && !state.logout && self.expires > state.cutoff
            && state.page == self.page && state.serials[self.slot] == self.serial
            && Instant::now() < self.deadline
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        self.ledger.lock().unwrap().reserved -= 1;
    }
}

pub struct Sounds {
    ledger: Shared,
    submit: mpsc::SyncSender<Option<Ticket>>,
    stopped: Mutex<mpsc::Receiver<()>>,
}

impl Sounds {
    pub fn new(resources: PathBuf) -> Self {
        Self::with_player(move |ticket| {
            let mut wav = resources.clone();
            for part in ["runtime", "server", "public", "message.wav"] {
                wav.push(part);
                if wav.symlink_metadata().ok()?.is_symlink() { return None; }
            }
            let meta = wav.metadata().ok()?;
            if !meta.is_file() || meta.len() != include_bytes!("../../public/message.wav").len() as u64 {
                return None;
            }
            if !ticket.current() { return None; }
            Command::new("/usr/bin/afplay")
                .arg(&wav)
                .env_clear()
                .current_dir("/")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn().ok()
        })
    }

    fn with_player<P: Player + Send + 'static>(start: impl Fn(&Ticket) -> Option<P> + Send + 'static) -> Self {
        let ledger = Shared::default();
        let (submit, jobs) = mpsc::sync_channel::<Option<Ticket>>(LIMIT + 1);
        let (finished, stopped) = mpsc::channel();
        let (launched, children) = mpsc::sync_channel(LIMIT);
        // A thread creation failure disconnects the channel and only disables sound.
        // A slow spawn must not delay cancellation of a different child.
        if thread::Builder::new().name("sound-reap".into()).spawn(move || {
            supervise(children);
            let _ = finished.send(());
        }).is_ok() {
            let _ = thread::Builder::new().name("sound-start".into()).spawn(move || {
                while let Ok(Some(ticket)) = jobs.recv() {
                    if !ticket.current() { continue; }
                    if let Some(mut player) = start(&ticket) {
                        if !ticket.current() { player.terminate(); }
                        if let Err(mpsc::SendError((_, mut player))) = launched.send((ticket, player)) {
                            player.terminate();
                            while !player.reaped() { thread::sleep(CHECK); }
                            break;
                        }
                    }
                }
            });
        }
        Self { ledger, submit, stopped: Mutex::new(stopped) }
    }

    pub fn page(&self) -> u32 {
        self.ledger.lock().unwrap().page
    }

    pub fn reset(&self) {
        let mut state = self.ledger.lock().unwrap();
        let Some(page) = state.page.checked_add(1) else {
            state.closed = true;
            let _ = self.submit.try_send(None);
            return;
        };
        state.page = page;
        state.cutoff = now_ms().saturating_add(10_000);
        state.serials.fill(0);
    }

    pub fn logout(&self, busy: bool) {
        let mut state = self.ledger.lock().unwrap();
        state.logout = busy;
        // Retire even starts already in flight between JS and the host.
        state.cutoff = now_ms().saturating_add(10_000);
    }

    pub fn change(&self, page: u32, slot: usize, serial: u32, play: bool,
                  expires: u64, completion: impl Send + 'static) {
        let mut state = self.ledger.lock().unwrap();
        if state.closed || page != state.page || slot >= LIMIT || serial <= state.serials[slot] {
            return;
        }
        // Keep the tombstone even when a cancellation overtakes its start over IPC.
        state.serials[slot] = serial;
        if !play || state.reserved >= LIMIT || state.logout || expires <= state.cutoff {
            return;
        }
        let Some(deadline) = expiry(expires) else { return };
        // An older occupant of this logical slot can still be reaping.
        // Its Drop releases only its own reservation, never the new serial.
        state.reserved += 1;
        drop(state);
        let _ = self.submit.try_send(Some(Ticket {
            ledger: self.ledger.clone(), page, slot, serial, deadline, expires,
            _completion: Box::new(completion),
        }));
    }

    pub fn close(&self) {
        let mut state = self.ledger.lock().unwrap();
        if !state.closed {
            state.closed = true;
            let _ = self.submit.try_send(None);
        }
    }

    // Only at final process teardown, after the desktop service has stopped.
    pub fn drain(&self) {
        let _ = self.stopped.lock().unwrap().recv_timeout(Duration::from_millis(150));
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn expiry(expires: u64) -> Option<Instant> {
    let remaining = expires.checked_sub(now_ms())?;
    (1..=10_000).contains(&remaining).then(|| Instant::now() + Duration::from_millis(remaining))
}

trait Player {
    fn reaped(&mut self) -> bool;
    fn terminate(&mut self);
}

impl Player for Child {
    fn reaped(&mut self) -> bool {
        matches!(self.try_wait(), Ok(Some(_)))
    }

    fn terminate(&mut self) {
        let _ = self.kill();
    }
}

fn supervise<P: Player>(children: mpsc::Receiver<(Ticket, P)>) {
    let mut active: Vec<(Ticket, P)> = Vec::with_capacity(LIMIT);
    let mut closing = false;
    loop {
        active.retain_mut(|(ticket, player)| {
            if player.reaped() { return false; }
            if closing || !ticket.current() {
                player.terminate();
                return !player.reaped();
            }
            true
        });
        if closing {
            if active.is_empty() { return; }
            thread::sleep(CHECK);
        } else if active.is_empty() {
            match children.recv() {
                Ok(pair) => active.push(pair),
                Err(_) => return,
            }
        } else {
            match children.recv_timeout(CHECK) {
                Ok(pair) => active.push(pair),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => closing = true,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};

    #[derive(Clone, Default)]
    struct Fake {
        killed: Arc<AtomicBool>,
        finished: Arc<AtomicBool>,
    }

    impl Player for Fake {
        fn reaped(&mut self) -> bool { self.finished.load(SeqCst) }
        fn terminate(&mut self) { self.killed.store(true, SeqCst); }
    }

    fn wait(check: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(2);
        while !check() {
            assert!(Instant::now() < until, "worker did not advance");
            thread::sleep(Duration::from_millis(1));
        }
    }

    fn play(s: &Sounds, slot: usize, serial: u32) {
        s.change(s.page(), slot, serial, true, now_ms() + 10_000, ());
    }

    fn busy(s: &Sounds) -> usize {
        s.ledger.lock().unwrap().reserved
    }

    #[test]
    fn cancel_before_arrival_old_page_expiry_and_replay_never_start() {
        let count = Arc::new(AtomicUsize::new(0));
        let started = count.clone();
        let sounds = Sounds::with_player(move |_| {
            started.fetch_add(1, SeqCst);
            None::<Fake>
        });
        sounds.change(0, 0, 2, false, 0, ());
        play(&sounds, 0, 1);
        play(&sounds, 0, 2);
        sounds.change(0, 0, 3, true, now_ms(), ());
        sounds.change(0, 0, 4, true, now_ms() + 20_000, ());
        play(&sounds, LIMIT, 5);
        sounds.reset();
        thread::sleep(Duration::from_millis(2));
        sounds.change(0, 0, 6, true, now_ms() + 500, ());
        assert_eq!(busy(&sounds), 0);
        play(&sounds, 0, 1);
        wait(|| busy(&sounds) == 0);
        play(&sounds, 0, 1);
        play(&sounds, 0, 2);
        wait(|| busy(&sounds) == 0);
        sounds.close();
        sounds.drain();
        assert_eq!(count.load(SeqCst), 2);
    }

    #[test]
    fn blocked_spawn_does_not_hold_cancel_or_reaper_and_late_handles_are_killed() {
        let first = Fake::default();
        let late = Fake::default();
        let a = first.clone();
        let b = late.clone();
        let count = Arc::new(AtomicUsize::new(0));
        let n = count.clone();
        let (go, gate) = mpsc::channel();
        let sounds = Sounds::with_player(move |_| {
            if n.fetch_add(1, SeqCst) == 0 { return Some(a.clone()); }
            gate.recv().unwrap();
            Some(b.clone())
        });
        play(&sounds, 0, 1);
        play(&sounds, 1, 1);
        wait(|| count.load(SeqCst) == 2);
        play(&sounds, 2, 1);
        for slot in 0..3 { sounds.change(0, slot, 2, false, 0, ()); }
        wait(|| first.killed.load(SeqCst));
        assert_eq!(busy(&sounds), 3);
        first.finished.store(true, SeqCst);
        wait(|| busy(&sounds) == 2);
        go.send(()).unwrap();
        wait(|| late.killed.load(SeqCst));
        late.finished.store(true, SeqCst);
        wait(|| busy(&sounds) == 0);
        sounds.close();
        sounds.drain();
        assert_eq!(count.load(SeqCst), 2);
    }

    #[test]
    fn all_twenty_stay_reserved_until_reaped_even_after_reload() {
        let old = Fake::default();
        let next = Fake::default();
        let a = old.clone();
        let b = next.clone();
        let count = Arc::new(AtomicUsize::new(0));
        let n = count.clone();
        let sounds = Sounds::with_player(move |_| {
            Some(if n.fetch_add(1, SeqCst) < LIMIT { a.clone() } else { b.clone() })
        });
        for i in 0..LIMIT { play(&sounds, i, 1); }
        wait(|| count.load(SeqCst) == LIMIT);
        sounds.reset();
        wait(|| old.killed.load(SeqCst));
        for i in 0..2000 { play(&sounds, i % LIMIT, i as u32 + 1); }
        assert_eq!(busy(&sounds), LIMIT);
        assert_eq!(count.load(SeqCst), LIMIT);
        old.finished.store(true, SeqCst);
        wait(|| busy(&sounds) == 0);
        play(&sounds, 0, 3000);
        wait(|| count.load(SeqCst) == LIMIT + 1);
        sounds.change(1, 0, 2999, false, 0, ());
        sounds.change(0, 0, 3001, false, 0, ());
        assert!(!next.killed.load(SeqCst));
        sounds.close();
        wait(|| next.killed.load(SeqCst));
        play(&sounds, 1, 3002);
        next.finished.store(true, SeqCst);
        sounds.drain();
        assert_eq!(busy(&sounds), 0);
        assert_eq!(count.load(SeqCst), LIMIT + 1);
    }

    #[test]
    fn logout_retires_inflight_and_bounded_timeout_does_not_need_js() {
        let first = Fake::default();
        let second = Fake::default();
        let a = first.clone();
        let b = second.clone();
        let count = Arc::new(AtomicUsize::new(0));
        let n = count.clone();
        let sounds = Sounds::with_player(move |_| {
            Some(if n.fetch_add(1, SeqCst) == 0 { a.clone() } else { b.clone() })
        });
        let cutoff = now_ms() + 10_000;
        play(&sounds, 0, 1);
        wait(|| count.load(SeqCst) == 1);
        sounds.logout(true);
        play(&sounds, 1, 1);
        wait(|| first.killed.load(SeqCst));
        first.finished.store(true, SeqCst);
        sounds.logout(false);
        sounds.change(0, 1, 2, true, cutoff, ());
        wait(|| busy(&sounds) == 0);
        thread::sleep(Duration::from_millis(2));
        play(&sounds, 1, 3);
        wait(|| count.load(SeqCst) == 2);
        second.finished.store(true, SeqCst);
        wait(|| busy(&sounds) == 0);
        assert!(!second.killed.load(SeqCst));
        sounds.close();
        sounds.drain();
        let timed = Fake::default();
        let child = timed.clone();
        let s = Sounds::with_player(move |_| Some(child.clone()));
        let (done, end) = mpsc::channel::<()>();
        s.change(0, 0, 1, true, now_ms() + 100, done);
        wait(|| timed.killed.load(SeqCst));
        assert!(matches!(end.try_recv(), Err(mpsc::TryRecvError::Empty)));
        timed.finished.store(true, SeqCst);
        assert!(matches!(end.recv_timeout(Duration::from_secs(1)), Err(mpsc::RecvTimeoutError::Disconnected)));
        s.close();
        s.drain();
    }

    #[test]
    fn new_document_can_use_free_capacity_while_old_slot_zero_is_reaping() {
        reuse_before_reap(true);
    }

    #[test]
    fn same_document_can_reuse_cancelled_slot_after_other_nineteen_finish() {
        reuse_before_reap(false);
    }

    fn reuse_before_reap(reload: bool) {
        let old = Fake::default();
        let others = Fake::default();
        let new = Fake::default();
        let (a, b, c) = (old.clone(), others.clone(), new.clone());
        let started = Arc::new(AtomicUsize::new(0));
        let count = started.clone();
        let total = if reload { 1 } else { LIMIT };
        let s = Sounds::with_player(move |_| {
            let index = count.fetch_add(1, SeqCst);
            Some(if index == 0 { a.clone() } else if index < total { b.clone() } else { c.clone() })
        });
        for i in 0..total { play(&s, i, 1); }
        wait(|| started.load(SeqCst) == total);
        others.finished.store(true, SeqCst);
        wait(|| busy(&s) == 1);
        if reload { s.reset(); } else { s.change(0, 0, 2, false, 0, ()); }
        wait(|| old.killed.load(SeqCst));
        let serial = if reload { 1 } else { 3 };
        play(&s, 0, serial);
        assert_eq!(busy(&s), 2, "19 free places but a new arrival was discarded");
        wait(|| started.load(SeqCst) == total + 1);
        old.finished.store(true, SeqCst);
        wait(|| busy(&s) == 1);
        s.change(0, 0, 2, false, 0, ());
        thread::sleep(CHECK * 3);
        assert!(!new.killed.load(SeqCst));
        assert_eq!(busy(&s), 1);
        s.change(s.page(), 0, serial + 1, false, 0, ());
        wait(|| new.killed.load(SeqCst));
        new.finished.store(true, SeqCst);
        wait(|| busy(&s) == 0);
        s.close();
        s.drain();
        assert_eq!(started.load(SeqCst), total + 1);
    }
}
