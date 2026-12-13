"""Tiny additive/FM synthesizer used to render Brainy's original music."""
import numpy as np
from functools import lru_cache
from scipy.signal import fftconvolve, butter, sosfilt, lfilter, resample_poly, resample

SR = 44100
rng = np.random.default_rng(7)  # fixed seed: the music renders identically every time


def mtof(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def tt(dur):
    return np.arange(int(dur * SR)) / SR


class Bus:
    """A stereo track with an optional reverb send."""

    def __init__(self, length_s, reverb=0.0):
        self.buf = np.zeros((2, int(length_s * SR) + SR))
        self.reverb = reverb

    def add(self, sig, start_s, gain=1.0, pan=0.0):
        i = int(round(start_s * SR))
        if i >= self.buf.shape[1]:
            return
        sig = sig[: self.buf.shape[1] - i]
        l = np.cos((pan + 1) * np.pi / 4) * gain
        r = np.sin((pan + 1) * np.pi / 4) * gain
        self.buf[0, i:i + len(sig)] += sig * l * np.sqrt(2)
        self.buf[1, i:i + len(sig)] += sig * r * np.sqrt(2)


def reverb_ir(seconds=1.8, decay=0.45, bright=5000):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    sos = butter(2, bright, 'low', fs=SR, output='sos')
    irs = []
    for _ in range(2):
        noise = rng.standard_normal(n) * np.exp(-t / decay)
        irs.append(sosfilt(sos, noise))
    ir = np.array(irs)
    return ir / np.sqrt((ir ** 2).sum(axis=1, keepdims=True))


def apply_reverb(buf, mix, ir):
    if mix <= 0:
        return buf
    wet = np.array([fftconvolve(buf[c], ir[c])[: buf.shape[1]] for c in range(2)])
    return buf + wet * mix


# ---------------- instruments ----------------

def additive(freq, dur, harmonics, amp_fn, vibrato=(0, 0, 0), odd_only=False, detune=0.0):
    """Sum of harmonics with per-harmonic amplitude envelopes amp_fn(k, t)."""
    t = tt(dur)
    rate, depth, delay = vibrato
    vib = 1.0
    if depth:
        ramp = np.clip((t - delay) / 0.25, 0, 1)
        vib = 1 + (2 ** (depth / 12) - 1) * np.sin(2 * np.pi * rate * t) * ramp
    phase = 2 * np.pi * np.cumsum(freq * vib * (1 + detune)) / SR
    out = np.zeros_like(t)
    for k in range(1, harmonics + 1):
        if odd_only and k % 2 == 0:
            continue
        if freq * k > SR * 0.45:
            break
        out += amp_fn(k, t) * np.sin(k * phase)
    return out


def ar(t, attack, release_start, release):
    a = np.clip(t / max(attack, 1e-4), 0, 1)
    r = np.clip(1 - (t - release_start) / max(release, 1e-4), 0, 1)
    return a * r


def pluck_bass(m, dur, vel=1.0):
    f = mtof(m)
    d = dur + 0.08
    sig = additive(f, d, 24, lambda k, t: (1 / k) * np.exp(-t * (2.5 + 1.6 * k)))
    t = tt(d)
    sig *= ar(t, 0.004, dur, 0.07)
    sig += 0.5 * np.sin(2 * np.pi * f * t) * np.exp(-t * 2.0) * ar(t, 0.004, dur, 0.07)  # round sub
    return sig * vel * 0.55


def rhodes(m, dur, vel=1.0):
    f = mtof(m)
    d = dur + 0.6
    t = tt(d)
    index = 1.6 * vel * np.exp(-t / 0.25) + 0.25
    car = np.sin(2 * np.pi * f * t + index * np.sin(2 * np.pi * f * t))
    tine = 0.18 * np.sin(2 * np.pi * f * 7.0 * t) * np.exp(-t * 18)
    env = np.exp(-t * 1.1) * ar(t, 0.003, dur, 0.5)
    trem = 1 + 0.12 * np.sin(2 * np.pi * 4.5 * t)
    return (car + tine) * env * trem * vel * 0.22


def mellow_lead(m, dur, vel=1.0):
    """Vibraphone-meets-soft-square lead for the lobby."""
    f = mtof(m)
    d = dur + 0.35
    t = tt(d)
    body = additive(f, d, 9, lambda k, t: (1 / k ** 2) * np.exp(-t * 0.8 * k), vibrato=(5.2, 0.12, 0.18), odd_only=True)
    bell = 0.35 * np.sin(2 * np.pi * f * 4 * t) * np.exp(-t * 9)
    env = ar(t, 0.008, dur, 0.3) * (0.75 + 0.25 * np.exp(-t * 3))
    return (body + bell) * env * vel * 0.32


def supersaw(m, dur, vel=1.0, bright=1.0):
    f = mtof(m)
    d = dur + 0.12
    t = tt(d)
    out = np.zeros_like(t)
    for det in (-0.006, 0.0, 0.007):
        out += additive(f, d, 22, lambda k, t: (1 / k) * np.exp(-t * (0.6 + 0.25 * k / bright)), vibrato=(5.5, 0.08, 0.2), detune=det)
    return out * ar(t, 0.006, dur, 0.1) * vel * 0.13


def square_pluck(m, dur, vel=1.0, bright=1.0):
    f = mtof(m)
    d = dur + 0.05
    sig = additive(f, d, 15, lambda k, t: (1 / k) * np.exp(-t * (6 + 3.0 * k / bright)), odd_only=True)
    t = tt(d)
    return sig * ar(t, 0.002, dur, 0.04) * vel * 0.2


def brass(m, dur, vel=1.0, vib_depth=0.15, scoop=0.0, wah=0.0, bend_end=0.0):
    f = mtof(m)
    d = dur + 0.25
    t = tt(d)
    pitch = np.ones_like(t)
    if scoop:
        pitch *= 2 ** (-scoop * np.exp(-t * 18) / 12)
    if bend_end:
        pitch *= 2 ** (bend_end * np.clip((t - dur * 0.55) / (dur * 0.45), 0, 1) ** 2 / 12)
    rate = 5.5
    vib = 1 + (2 ** (vib_depth / 12) - 1) * np.sin(2 * np.pi * rate * t) * np.clip((t - 0.12) / 0.3, 0, 1)
    phase = 2 * np.pi * np.cumsum(f * pitch * vib) / SR
    swell = np.clip(t / 0.06, 0, 1)
    wah_mod = 1 + wah * np.sin(2 * np.pi * 2.2 * t - np.pi / 2)
    out = np.zeros_like(t)
    for k in range(1, 26):
        if f * k > SR * 0.45:
            break
        # brightness grows with the attack, like a real horn opening up
        amp = (1 / k) * np.clip(swell * (1.6 * wah_mod) - (k - 1) * 0.06, 0, 1)
        out += amp * np.sin(k * phase)
    return out * ar(t, 0.02, dur, 0.22) * vel * 0.16


def bell(m, dur, vel=1.0):
    f = mtof(m)
    t = tt(dur + 1.2)
    sig = np.sin(2 * np.pi * f * t + 2.0 * np.exp(-t * 4) * np.sin(2 * np.pi * f * 3.5 * t))
    return sig * np.exp(-t * 2.5) * vel * 0.18


# ---------------- drums ----------------

@lru_cache(maxsize=None)
def kick(vel=1.0, punch=1.0):
    t = tt(0.45)
    f = 48 + 110 * punch * np.exp(-t * 32)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 7.5)
    click = rng.standard_normal(len(t)) * np.exp(-t * 400) * 0.25
    return np.tanh((body + click) * 1.6) * vel * 0.8


@lru_cache(maxsize=None)
def snare(vel=1.0, tone=190):
    t = tt(0.3)
    sos = butter(2, [1200, 6500], 'band', fs=SR, output='sos')
    noise = sosfilt(sos, rng.standard_normal(len(t))) * np.exp(-t * 20)
    body = np.sin(2 * np.pi * tone * t) * np.exp(-t * 28) * 0.6
    return (noise * 1.4 + body) * vel * 0.45


@lru_cache(maxsize=None)
def clap(vel=1.0):
    t = tt(0.35)
    sos = butter(2, [900, 3500], 'band', fs=SR, output='sos')
    n = sosfilt(sos, rng.standard_normal(len(t)))
    env = np.zeros_like(t)
    for off in (0, 0.011, 0.022):
        env += np.where(t >= off, np.exp(-(t - off) * 140), 0)
    env += np.where(t >= 0.03, np.exp(-(t - 0.03) * 16), 0) * 0.8
    return n * env * vel * 0.55


@lru_cache(maxsize=None)
def hat(vel=1.0, open_=False):
    d = 0.5 if open_ else 0.07
    t = tt(d)
    sos = butter(4, 7000, 'high', fs=SR, output='sos')
    n = sosfilt(sos, rng.standard_normal(len(t)))
    return n * np.exp(-t * (7 if open_ else 55)) * vel * 0.22


@lru_cache(maxsize=None)
def crash(vel=1.0):
    t = tt(2.4)
    sos = butter(2, 3500, 'high', fs=SR, output='sos')
    n = sosfilt(sos, rng.standard_normal(len(t)))
    return n * np.exp(-t * 1.6) * vel * 0.3


@lru_cache(maxsize=None)
def timpani(m=43, vel=1.0, dur=1.2):
    f = mtof(m)
    t = tt(dur)
    pitch = f * (1 + 0.04 * np.exp(-t * 12))
    body = np.sin(2 * np.pi * np.cumsum(pitch) / SR) + 0.4 * np.sin(2 * np.pi * np.cumsum(pitch * 1.5) / SR)
    sos = butter(2, 600, 'low', fs=SR, output='sos')
    skin = sosfilt(sos, rng.standard_normal(len(t))) * np.exp(-t * 30) * 0.6
    return (body * np.exp(-t * 2.8) + skin) * vel * 0.5


@lru_cache(maxsize=None)
def riser(dur):
    t = tt(dur)
    out = np.zeros_like(t)
    n = rng.standard_normal(len(t))
    # sweep a band-pass upward by crossfading a few fixed bands
    bands = [(400, 1200), (900, 2500), (2000, 5000), (4000, 9000)]
    for i, (lo, hi) in enumerate(bands):
        sos = butter(2, [lo, hi], 'band', fs=SR, output='sos')
        w = np.clip(1 - abs(t / dur * (len(bands) - 1) - i), 0, 1)
        out += sosfilt(sos, n) * w
    return out * (t / dur) ** 2 * 0.25


def xylophone(m, dur, vel=1.0):
    """Hard-mallet xylophone: bright, woody, short."""
    f = mtof(m)
    t = tt(max(dur, 0.05) + 0.45)
    tone = (np.sin(2 * np.pi * f * t) * np.exp(-t * 7)
            + 0.45 * np.sin(2 * np.pi * f * 3.0 * t) * np.exp(-t * 14)
            + 0.15 * np.sin(2 * np.pi * f * 6.1 * t) * np.exp(-t * 30))
    click = np.random.default_rng(int(m * 10)).standard_normal(len(t)) * np.exp(-t * 600) * 0.12
    return (tone + click) * np.clip(t / 0.0015, 0, 1) * vel * 0.32


def tuba(m, dur, vel=1.0):
    """Round, bouncy 'oom' with a tiny upward scoop."""
    f = mtof(m)
    d = dur + 0.08
    t = tt(d)
    pitch = f * 2 ** (-0.6 * np.exp(-t * 25) / 12)
    phase = 2 * np.pi * np.cumsum(pitch) / SR
    swell = np.clip(t / 0.03, 0, 1)
    out = np.zeros_like(t)
    for k in range(1, 12):
        out += (1 / k ** 1.6) * np.clip(swell * 1.3 - (k - 1) * 0.08, 0, 1) * np.sin(k * phase)
    return out * ar(t, 0.015, dur, 0.06) * (0.8 + 0.2 * np.exp(-t * 6)) * vel * 0.42


def pizz(m, dur, vel=1.0):
    """Pizzicato string pluck for the offbeat 'pah'."""
    f = mtof(m)
    d = dur + 0.25
    sig = additive(f, d, 14, lambda k, t: (1 / k) * np.exp(-t * (9 + 2.2 * k)))
    t = tt(d)
    return sig * np.clip(t / 0.002, 0, 1) * vel * 0.22


def slide_whistle(m_from, m_to, dur, vel=1.0):
    t = tt(dur)
    glide = m_from + (m_to - m_from) * (t / dur) ** 1.4
    f = mtof(glide) * (1 + 0.006 * np.sin(2 * np.pi * 7 * t))
    breath = np.random.default_rng(99).standard_normal(len(t)) * 0.04
    sig = np.sin(2 * np.pi * np.cumsum(f) / SR) + breath
    return sig * ar(t, 0.04, dur - 0.08, 0.08) * vel * 0.2


def triangle_ding(vel=1.0):
    t = tt(1.4)
    sig = sum(a * np.sin(2 * np.pi * 2637 * r * t) for a, r in ((1, 1), (0.5, 2.76), (0.3, 5.4)))
    return sig * np.exp(-t * 3.5) * vel * 0.09


def electric_guitar(m, dur, vel=1.0, drive=2.2, mute=False, bend=0.0, vibrato=0.0, bright=6200):
    """Karplus-Strong plucked string, tuned exactly, lightly overdriven.

    Each note is rendered at a sample rate where the string's delay is a whole number of
    samples, then resampled, so it is exactly in tune. `bend` scoops up into the note from
    that many semitones below; `vibrato` adds a gentle wobble (semitones) on held notes.
    """
    f = mtof(m)
    N = int(round(2 * SR / f - 0.5))
    sr_n = (N + 0.5) * f                       # string period = N + 0.5 samples exactly
    n = int((dur + 0.35) * sr_n)
    seed = int(m * 1000 + dur * 997 + vel * 101)
    exc = np.random.default_rng(seed).uniform(-1, 1, N)
    exc = sosfilt(butter(1, 2500 if mute else 7000, 'low', fs=sr_n, output='sos'), exc)
    x = np.zeros(n); x[:N] = exc * (0.6 + 0.4 * vel)
    damp = 0.982 if mute else 0.997
    a = np.zeros(N + 2); a[0] = 1; a[N] = -damp / 2; a[N + 1] = -damp / 2
    y = lfilter([1.0], a, x)
    y = resample(y, int(round(len(y) * SR / sr_n)))
    t = np.arange(len(y)) / SR
    if bend or vibrato:                         # pitch expression by reading the note at a varying speed
        semis = -bend * np.exp(-t * 28)
        if vibrato:
            semis = semis + vibrato * np.sin(2 * np.pi * 5.6 * t) * np.clip((t - 0.12) / 0.15, 0, 1)
        pos = np.cumsum(2 ** (semis / 12))
        pos = pos - pos[0]
        y = np.interp(pos, np.arange(len(y)), y, right=0.0)
    y = y * ar(t, 0.001, dur, 0.05)
    y = sosfilt(butter(1, 110, 'high', fs=SR, output='sos'), y)
    y = np.tanh(y * drive) / np.tanh(drive)                                # overdrive
    y = sosfilt(butter(2, bright, 'low', fs=SR, output='sos'), y)          # amp cabinet
    return y * vel * 0.4


def bass808(m, dur, vel=1.0, glide_to=None, punch=1.2):
    """Deep, saturated 808: punchy pitch drop, long body, optional slide into the next note."""
    d = dur + 0.06
    t = tt(d)
    f = mtof(m) * (1 + punch * np.exp(-t * 45))
    if glide_to is not None:
        g = np.clip((t - dur * 0.55) / (dur * 0.45), 0, 1)
        f = f * 2 ** ((glide_to - m) * g ** 1.5 / 12)
    sig = np.sin(2 * np.pi * np.cumsum(f) / SR)
    # aggressive saturation (with a little asymmetry for even harmonics) so it growls on phone speakers
    grit = np.tanh(sig * 6.0 + 0.35) - np.tanh(0.35)
    growl = sosfilt(butter(2, [140, 1800], 'band', fs=SR, output='sos'), grit)  # the part phones can play
    sig = 0.8 * sig + 1.0 * growl
    env = np.exp(-t * 0.9) * ar(t, 0.002, dur, 0.05)
    return sig * env * vel * 0.62


def whistle(m, dur, vel=1.0):
    """Friendly whistled lead: pure tone, a little breath, a small scoop and vibrato."""
    d = dur + 0.12
    t = tt(d)
    semis = -0.6 * np.exp(-t * 30) + 0.12 * np.sin(2 * np.pi * 5.4 * t) * np.clip((t - 0.15) / 0.2, 0, 1)
    f = mtof(m) * 2 ** (semis / 12)
    tone = np.sin(2 * np.pi * np.cumsum(f) / SR) + 0.08 * np.sin(2 * np.pi * np.cumsum(2 * f) / SR)
    breath = sosfilt(butter(2, [1500, 6000], 'band', fs=SR, output='sos'),
                     np.random.default_rng(int(m * 31 + dur * 1000)).standard_normal(len(t))) * 0.05
    return (tone + breath) * ar(t, 0.025, dur, 0.09) * vel * 0.22


def muted_trumpet(m, dur, vel=1.0):
    """Cartoon muted trumpet ("wah-mute" nasal tone), good for staccato hooks."""
    sig = brass(m, dur, vel, vib_depth=0.08, scoop=0.6)
    sig = sosfilt(butter(2, [550, 3200], 'band', fs=SR, output='sos'), sig)
    return sig * 2.2


def clarinet(m, dur, vel=1.0):
    """Woody, slightly comic clarinet (odd harmonics), best in its low register."""
    f = mtof(m)
    d = dur + 0.06
    t = tt(d)
    swell = np.clip(t / 0.025, 0, 1)
    phase = 2 * np.pi * f * t
    out = np.zeros_like(t)
    for k in range(1, 16, 2):
        if f * k > 4500:
            break
        out += (1 / k ** 1.1) * np.clip(swell * 1.4 - (k - 1) * 0.07, 0, 1) * np.sin(k * phase)
    breath = sosfilt(butter(2, [1200, 4000], 'band', fs=SR, output='sos'),
                     np.random.default_rng(int(m * 17 + dur * 1000)).standard_normal(len(t))) * 0.03
    return (out + breath) * ar(t, 0.015, dur, 0.05) * vel * 0.3


@lru_cache(maxsize=None)
def shaker(vel=1.0):
    t = tt(0.09)
    n = sosfilt(butter(2, 5500, 'high', fs=SR, output='sos'), np.random.default_rng(5).standard_normal(len(t)))
    return n * np.clip(t / 0.012, 0, 1) * np.exp(-t * 45) * vel * 0.2


@lru_cache(maxsize=None)
def woodblock(high=True, vel=1.0):
    """Short wooden 'tick' (high) or 'tock' (low) for the clock feel."""
    t = tt(0.12)
    f = 1650 if high else 1150
    sig = np.sin(2 * np.pi * f * t) + 0.5 * np.sin(2 * np.pi * f * 2.7 * t) * np.exp(-t * 90)
    return sig * np.exp(-t * 55) * vel * 0.22


def master(buf, target_rms_db=-15.0, ceiling=0.88):
    rms = np.sqrt(np.mean(buf ** 2))
    buf = buf * (10 ** (target_rms_db / 20) / max(rms, 1e-9))
    return np.tanh(buf / ceiling * 1.05) * ceiling
