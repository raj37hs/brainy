"""Brainy's original soundtrack: lobby loop, game theme loop, and game-over stingers.

Every piece is built around the same 2-bar "Brainy motif" (E-G-A-G-E-D / C-D-E-G-E)
so the music becomes recognisable. Rendering is deterministic: same notes, same sound, every time.
"""
import subprocess
import numpy as np
from synth import *

import os
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public', 'audio') + os.sep
LOOP_MARGIN = 3.0  # seconds of periodic music after one full loop; the app loops inside this window

# The Brainy motif (16th-note step, length in 16ths, MIDI note), shared by every track.
MOTIF_CALL = [(0, 2, 76), (2, 2, 79), (4, 3, 81), (7, 1, 79), (8, 2, 76), (10, 5, 74)]
MOTIF_ANSWER = [(16, 2, 72), (18, 2, 74), (20, 3, 76), (23, 3, 79), (26, 5, 76)]


def shift(notes, steps, semis=0):
    return [(s + steps, d, m + semis) for s, d, m in notes]


def render_loop(name, length, cycle_fn, buses, irs):
    """Render 3 cycles so reverb tails wrap around, keep one steady-state cycle + margin."""
    for c in range(3):
        cycle_fn(c * length)
    mix = sum(apply_reverb(b.buf, b.reverb, irs) for b in buses)
    seg = mix[:, int(round(length * SR)): int(round((2 * length + LOOP_MARGIN) * SR))]
    seg = master(seg)
    # sanity: the margin must repeat the start of the loop exactly (seamless looping)
    n = int(LOOP_MARGIN * SR) - 10
    Ls = int(round(length * SR))
    err = np.max(np.abs(seg[:, :n] - seg[:, Ls: Ls + n]))
    print(f'{name}: loop {length:.3f}s, seam error {err:.2e}')
    return seg


def save(name, audio, bitrate='160k'):
    wav = f'/tmp/{name}.wav'
    import scipy.io.wavfile as wf
    wf.write(wav, SR, (audio.T * 32767).astype(np.int16))
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', wav, '-codec:a', 'libmp3lame', '-b:a', bitrate, OUT + name + '.mp3'], check=True)


# ======================= LOBBY: "Brainy Hangout" (home screen & pre-game lobbies) =======================
# Medium pace, friendly and inviting: strummed ukulele, round bass, soft claps and shaker,
# and a whistled Brainy motif with room to breathe.
def lobby():
    bpm, bars, swing = 108, 16, 0.56
    d16 = 60 / bpm / 4
    L = round(bars * 16 * d16 * SR) / SR
    tot = 3 * L + 4
    irs = reverb_ir(1.5, 0.4, 6500)
    drums, bass_b, uke, lead_b = Bus(tot, 0.08), Bus(tot, 0.04), Bus(tot, 0.18), Bus(tot, 0.3)

    def at(step):  # light swing on 8ths and 16ths
        beat, pos = divmod(step, 4)
        offs = {0: 0, 1: 2 * d16 * swing, 2: 4 * d16 * swing, 3: 4 * d16 * swing + 2 * d16 * (1 - swing)}[pos]
        return beat * 4 * d16 + offs

    chords = [(48, [60, 64, 67, 72]), (45, [57, 60, 64, 69]), (41, [57, 60, 65, 69]), (43, [55, 59, 62, 67])]  # C Am F G
    strum = [(0, 'D', 1.0), (4, 'D', 0.8), (6, 'U', 0.6), (10, 'U', 0.6), (12, 'D', 0.8), (14, 'U', 0.55)]
    melody = {  # bar -> notes (16th step, length, note): the motif, then space
        0: [(0, 2, 76), (2, 2, 79), (4, 2, 81), (6, 5, 79)],
        1: [(0, 2, 76), (2, 2, 74), (4, 7, 72)],
        2: [(0, 2, 81), (2, 2, 79), (4, 2, 77), (6, 5, 76)],
        3: [(0, 2, 74), (2, 2, 76), (4, 8, 79)],
        4: [(0, 2, 76), (2, 2, 79), (4, 2, 81), (6, 5, 79)],
        5: [(0, 2, 76), (2, 2, 74), (4, 7, 72)],
        6: [(0, 2, 81), (2, 2, 79), (4, 2, 77), (6, 5, 76)],
        7: [(0, 2, 76), (2, 2, 74), (4, 8, 74)],
    }
    c_major = [0, 2, 4, 5, 7, 9, 11]

    def third_below(m):
        pc = m % 12; i = c_major.index(pc); target = c_major[(i - 2) % 7]
        return m - ((pc - target) % 12)

    def cycle(t0):
        for b in range(bars):
            base = b * 16
            root, voicing = chords[b % 4]
            nxt = chords[(b + 1) % 4][0]
            for s in (0, 8):
                drums.add(kick(0.55, punch=0.6), t0 + at(base + s))
            for s in (4, 12):
                drums.add(clap(0.45), t0 + at(base + s), pan=0.1)
            for s in range(0, 16, 2):
                drums.add(shaker(0.8 if s % 4 == 2 else 0.5), t0 + at(base + s), pan=0.35)
            # bass: root, fifth, a step toward the next chord
            bass_b.add(pluck_bass(root - 12 if root > 44 else root, 5 * d16, 0.8), t0 + at(base))
            bass_b.add(pluck_bass((root - 12 if root > 44 else root) + 7, 3 * d16, 0.6), t0 + at(base + 8))
            step = (nxt - 12 if nxt > 44 else nxt)
            bass_b.add(pluck_bass(step - 1 if step > (root - 12 if root > 44 else root) else step + 2, 2 * d16, 0.5), t0 + at(base + 14))
            # ukulele strum
            for s, direction, v in strum:
                notes = voicing if direction == 'D' else voicing[::-1]
                for k, n in enumerate(notes):
                    uke.add(electric_guitar(n, 2 * d16, v * (0.9 if k else 1.0), drive=0.4, bright=7500),
                            t0 + at(base + s) + k * 0.011, pan=-0.3 + k * 0.2)
            # whistled melody: first half alone, second half with a soft harmony
            for s, d, m in melody.get(b % 8, []):
                lead_b.add(whistle(m, d * d16, 0.9), t0 + at(base + s), pan=0.05)
                if b >= 8:
                    lead_b.add(mellow_lead(third_below(m), d * d16, 0.45), t0 + at(base + s), pan=-0.25)

    save('lobby', render_loop('lobby', L, cycle, [drums, bass_b, uke, lead_b], irs))
    return None, L


# ======================= LOUNGE: "Brainy Lounge" (after a game, deciding on the next) =======================
# Background music: slow chord changes, lots of space, a three-note motif phrase then a rest.
def lounge():
    bpm, bars, swing = 92, 16, 0.6
    d16 = 60 / bpm / 4
    L = round(bars * 16 * d16 * SR) / SR  # whole number of samples, so the loop repeats exactly
    tot = 3 * L + 4
    irs = reverb_ir(2.0, 0.55, 5500)
    drums, bass_b, keys, lead_b = Bus(tot, 0.1), Bus(tot, 0.06), Bus(tot, 0.32), Bus(tot, 0.4)

    def at(step):  # swung 8ths
        beat, pos = divmod(step, 4)
        offs = {0: 0, 1: 2 * d16 * swing, 2: 4 * d16 * swing, 3: 4 * d16 * swing + 2 * d16 * (1 - swing)}[pos]
        return beat * 4 * d16 + offs

    # one chord every 2 bars: Cmaj9 - Am7 - Dm9 - G13
    chords = [(36, [52, 55, 59, 62]), (45, [55, 60, 64, 67]), (38, [53, 57, 60, 64]), (43, [53, 57, 59, 64])]
    phrase_up = [(0, 4, 76), (4, 4, 79), (8, 7, 81)]    # E  G  A   (the motif's opening)
    phrase_down = [(0, 4, 79), (4, 4, 76), (8, 7, 74)]  # G  E  D   (its answer)
    melody = {0: phrase_up, 2: phrase_down, 4: phrase_up, 6: [(0, 4, 79), (4, 4, 77), (8, 7, 74)],
              8: phrase_up, 10: phrase_down, 12: phrase_up, 14: [(0, 4, 79), (4, 4, 76), (8, 7, 72)]}

    def cycle(t0):
        for b in range(bars):
            base = b * 16
            root, voicing = chords[(b // 2) % 4]
            nxt = chords[((b // 2) + 1) % 4][0]
            first = b % 2 == 0
            # drums: gentle kick on 1 and 3, soft rim on 2 and 4, light swung 8th hats
            for s in (0, 8):
                drums.add(kick(0.55, punch=0.55), t0 + at(base + s))
            for s in (4, 12):
                drums.add(snare(0.22, tone=330), t0 + at(base + s), pan=0.1)
            for s in range(0, 16, 2):
                drums.add(hat(0.2 if s % 4 == 0 else 0.13), t0 + at(base + s), pan=0.3)
            # bass: a couple of notes per bar, with a walk into the next chord
            if first:
                bass_b.add(pluck_bass(root, 6 * d16, 0.85), t0 + at(base))
                bass_b.add(pluck_bass(root + 7, 2 * d16, 0.55), t0 + at(base + 10))
            else:
                bass_b.add(pluck_bass(root, 3 * d16, 0.6), t0 + at(base + 6))
                bass_b.add(pluck_bass(nxt - 1 if nxt > root else nxt + 1, 3 * d16, 0.55), t0 + at(base + 12))
            # electric piano: one long chord, then a soft echo; second bar just a light touch
            hits = [(0, 7, 0.75), (10, 2, 0.4)] if first else [(6, 4, 0.45)]
            for s, d, v in hits:
                for k, n in enumerate(voicing):
                    keys.add(rhodes(n, d * d16, v), t0 + at(base + s) + k * 0.008, pan=-0.25 + k * 0.15)
            for s, d, m in melody.get(b, []):
                lead_b.add(mellow_lead(m, d * d16, 0.8), t0 + at(base + s), pan=0.1)

    save('lounge', render_loop('lounge', L, cycle, [drums, bass_b, keys, lead_b], irs))
    return None, L


# ======================= GAME: "Brainy Countdown" =======================
# Cartoon suspense: repeated pizzicato notes, a woodblock clock, a grounded clarinet hook and brass
# stabs. The key creeps up a half step (A minor, B-flat minor, B minor) to build anticipation,
# then climbing stabs, a snare roll and a faster clock lead back to the start.
def game():
    bpm, bars = 150, 16
    d16 = 60 / bpm / 4
    L = round(bars * 16 * d16 * SR) / SR
    tot = 3 * L + 4
    irs = reverb_ir(1.2, 0.3, 7000)
    drums, clock, strings, low, horns, fx = (Bus(tot, 0.06), Bus(tot, 0.08), Bus(tot, 0.15),
                                             Bus(tot, 0.06), Bus(tot, 0.22), Bus(tot, 0.15))
    # Grounded hook in the middle register (G3-E4): short, stepwise, always landing back home.
    hook_a = [(0, 2, 57), (2, 2, 57), (4, 2, 60), (6, 2, 57), (8, 2, 64), (10, 2, 62), (12, 2, 60)]  # A A C A  E D C
    hook_b = [(0, 2, 57), (2, 2, 57), (4, 2, 60), (6, 2, 57), (8, 2, 55), (10, 3, 57)]              # A A C A  G A

    def key_shift(b):  # semitones above A minor for each bar
        return 0 if b < 8 else 1 if b < 12 else 2

    def cycle(t0):
        for b in range(bars):
            base = t0 + b * 16 * d16
            k = key_shift(b)
            final = b >= 14
            # drums: bouncy kick on 1 & 3, snare on 2 & 4
            for s in (0, 8):
                drums.add(kick(0.75, punch=0.7), base + s * d16)
            for s in (4, 12):
                drums.add(snare(0.45, tone=230), base + s * d16, pan=0.05)
            # the clock: tick-tock 8ths, 16ths in the last two bars
            for s in range(0, 16, 1 if final else 2):
                clock.add(woodblock(high=(s % 4 == 0), vel=0.9 if s % 2 == 0 else 0.6), base + s * d16, pan=0.3)
            # suspense ostinato: repeated pizzicato 8ths, root and fifth
            for s in range(0, 16, 2):
                n = 57 + k + (7 if s in (4, 12) else 0)
                strings.add(pizz(n, d16 * 1.2, 0.9 if s % 4 == 0 else 0.7), base + s * d16, pan=-0.3)
                strings.add(pizz(n + 12, d16 * 1.2, 0.5), base + s * d16, pan=0.3)
            # plucked bass on the beat
            for s in (0, 4, 8, 12):
                low.add(pizz(45 + k - 12 if s % 8 == 0 else 45 + k - 5, d16 * 2.5, 1.0), base + s * d16)
            # brass stabs mark the start of each 4-bar section
            if b % 4 == 0:
                for n in (57, 60, 64):
                    horns.add(brass(n + k, d16 * 1.5, 0.8, vib_depth=0), base, pan=-0.2)
                drums.add(crash(0.45), base, pan=0.2)
            # muted trumpet hook (bars 3-13)
            if 2 <= b < 14:
                for i, (s, d, m) in enumerate(hook_a if b % 2 == 0 else hook_b):
                    accent = 1.0 if i in (0, 4) else 0.8
                    horns.add(clarinet(m + k, d * d16 * 0.7, accent), base + s * d16, pan=0.1)
                    strings.add(pizz(m + k, d16 * 1.2, 0.75 * accent), base + s * d16, pan=0.0)
            # final stretch: climbing brass stabs on every beat + snare roll
            if final:
                for i, s in enumerate((0, 4, 8, 12)):
                    step = (b - 14) * 4 + i
                    for n in (59, 62, 66):
                        horns.add(brass(n + step, d16 * 1.2, 0.65 + 0.04 * step, vib_depth=0), base + s * d16, pan=-0.15)
                if b == 15:
                    for s in range(16):
                        drums.add(snare(0.18 + 0.4 * s / 16, tone=240), base + s * d16, pan=0.1)

    save('game', render_loop('game', L, cycle, [drums, clock, strings, low, horns, fx], irs))
    return L


# ======================= STINGERS =======================
def stinger(name, build, length, rms=-14.5):
    irs = reverb_ir(2.0, 0.5, 6000)
    buses = build(length)
    mix = sum(apply_reverb(b.buf, b.reverb, irs) for b in buses)
    mix = mix[:, : int(length * SR)]
    fade = np.ones(mix.shape[1]); f = int(0.4 * SR); fade[-f:] = np.linspace(1, 0, f)
    mix = master(mix * fade, target_rms_db=rms)
    save(name, mix, '160k')
    print(f'{name}: {length:.2f}s')


def victory(length):
    d16 = 60 / 132 / 4
    horns, perc, sparkle = Bus(length, 0.3), Bus(length, 0.2), Bus(length, 0.45)
    run = [76, 79, 81, 79, 76, 74, 72, 74]  # the motif, as a quick fanfare run
    for i, m in enumerate(run):
        horns.add(brass(m, d16 * 0.9, 0.85, vib_depth=0), i * d16, pan=0.1)
    horns.add(brass(76, d16 * 1.8, 0.95, vib_depth=0), 8 * d16)
    horns.add(brass(79, d16 * 1.8, 0.95, vib_depth=0), 10 * d16)
    big = 12 * d16
    for i, m in enumerate([60, 64, 67, 72, 76]):
        horns.add(brass(m, 2.6, 0.75, vib_depth=0.12), big + i * 0.004, pan=-0.4 + i * 0.2)
    horns.add(brass(84, 2.6, 1.0, vib_depth=0.18, scoop=2), big, pan=0.05)
    for i in range(12):  # timpani roll into the big chord
        perc.add(timpani(43 if i % 2 else 48, 0.25 + 0.06 * i, 0.4), i * d16, pan=-0.1)
    perc.add(timpani(36, 1.0, 2.0), big)
    perc.add(crash(1.0), big, pan=0.2)
    perc.add(kick(0.9, punch=0.6), big)
    for i, m in enumerate([84, 88, 91, 96]):
        sparkle.add(bell(m, 0.6, 0.8), big + 0.35 + i * d16, pan=-0.3 + i * 0.2)
    return [horns, perc, sparkle]


def defeat(length):
    bone, perc = Bus(length, 0.25), Bus(length, 0.15)
    notes = [(67, 0.42), (66, 0.42), (65, 0.42)]  # wah... wah... wah...
    t = 0.05
    for m, d in notes:
        bone.add(brass(m - 12, d * 0.92, 0.95, vib_depth=0.05, scoop=1.5, wah=0.6), t)
        t += d
    bone.add(brass(64 - 12, 1.9, 1.0, vib_depth=0.55, scoop=1.0, wah=0.8), t)  # ...waaaah (wobbly)
    perc.add(timpani(40, 0.5, 1.5), t + 0.05)
    return [bone, perc]


def draw(length):
    d16 = 60 / 132 / 4
    horns, perc = Bus(length, 0.3), Bus(length, 0.2)
    for i, m in enumerate([76, 79, 81, 79]):
        horns.add(brass(m, d16 * 0.85, 0.85, vib_depth=0), i * d16, pan=0.1)
    horns.add(brass(74, 1.25, 0.9, vib_depth=0.1, bend_end=1.0), 4 * d16)  # "...huh?"
    horns.add(brass(67, 1.25, 0.5, vib_depth=0.1), 4 * d16, pan=-0.3)
    for i, s in enumerate((0, 2, 4, 5)):
        perc.add(snare(0.25, tone=320 + 60 * i), s * d16, pan=0.3 - 0.2 * i)
    return [horns, perc]


if __name__ == '__main__':
    import os, json
    os.makedirs(OUT, exist_ok=True)
    _, lobby_len = lobby()      # rendered first: keeps its sound identical to the original
    _, lounge_len = lounge()
    game_len = game()
    stinger('win', victory, 4.9)
    stinger('lose', defeat, 3.9, rms=-15.5)
    stinger('draw', draw, 2.6)
    meta = {'lobby': {'loopStart': 1.0, 'loopLength': round(lobby_len, 6)},
            'lounge': {'loopStart': 1.0, 'loopLength': round(lounge_len, 6)},
            'game': {'loopStart': 1.0, 'loopLength': round(game_len, 6)}}
    json.dump(meta, open(OUT + 'loops.json', 'w'), indent=1)
    print(meta)
