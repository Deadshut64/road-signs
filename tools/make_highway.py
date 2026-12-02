"""Генератор фонового звука шоссе для главного меню.

Звук создаётся полностью с нуля (шум + синтез), поэтому права на него
принадлежат авторам игры, лицензия сторонних библиотек не нужна.

Запуск:  python3 tools/make_highway.py audio/menu.mp3
Нужны: numpy, scipy, ffmpeg.
"""
import subprocess
import sys
import tempfile

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt, sosfiltfilt

SR = 44100
LENGTH = 90.0            # секунд, запись закольцована
SEED = 7
rng = np.random.default_rng(SEED)
N = int(SR * LENGTH)
out = np.zeros((2, N))


def sos(kind, freq, order=2):
    return butter(order, freq, btype=kind, fs=SR, output='sos')


def circular_filtered_noise(n, kind, freq, order=2, brown=False):
    """Шум, отфильтрованный по кругу (через FFT), — без шва при зацикливании."""
    x = rng.standard_normal(n)
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    f[0] = 1e-3
    if brown:
        X /= np.maximum(f, 20) / 20
    if kind == 'low':
        X /= np.sqrt(1 + (f / freq) ** (2 * order))
    elif kind == 'band':
        lo, hi = freq
        X /= np.sqrt(1 + (lo / f) ** (2 * order)) * np.sqrt(1 + (f / hi) ** (2 * order))
    y = np.fft.irfft(X, n)
    return y / np.std(y)


def add_wrapped(sig_lr, start):
    """Добавить стерео-фрагмент в общую дорожку с переносом через конец (для бесшовной петли)."""
    n = sig_lr.shape[1]
    idx = (np.arange(n) + start) % N
    np.add.at(out[0], idx, sig_lr[0])
    np.add.at(out[1], idx, sig_lr[1])


# ---- 1. Далёкий гул дороги: тихий, с медленными «волнами» плотности движения ----
roar = circular_filtered_noise(N, 'low', 320, order=2, brown=True)
swell = circular_filtered_noise(N, 'low', 0.08, order=1)            # очень медленная модуляция
swell = 0.75 + 0.25 * swell / np.max(np.abs(swell))
roar_r = np.roll(circular_filtered_noise(N, 'low', 320, order=2, brown=True), 1234)
out[0] += 0.05 * roar * swell
out[1] += 0.05 * (0.6 * roar + 0.4 * roar_r) * swell

C = 343.0  # скорость звука


def vehicle_pass(t_center, kind, direction):
    """Один проезд машины мимо слушателя."""
    if kind == 'truck':
        speed = rng.uniform(20, 24)            # м/с
        dist = rng.uniform(9, 16)
        half = 6.0
        loud = rng.uniform(0.9, 1.1)
    elif kind == 'moto':
        speed = rng.uniform(28, 34)
        dist = rng.uniform(5, 9)
        half = 4.0
        loud = rng.uniform(0.5, 0.7)
    else:
        speed = rng.uniform(24, 31)
        dist = rng.uniform(5, 14) if direction > 0 else rng.uniform(11, 18)   # две полосы: ближняя и дальняя
        half = 4.5
        loud = rng.uniform(0.55, 0.85)

    n = int(2 * half * SR)
    t = (np.arange(n) / SR) - half
    x = speed * t
    r = np.sqrt(x ** 2 + dist ** 2)
    closeness = dist / r                                   # 1 рядом, -> 0 вдали
    amp = loud * closeness ** 1.6                          # затухание с расстоянием
    edge = np.minimum(1, np.minimum(t + half, half - t) / 0.6)   # мягкие края фрагмента
    amp *= np.clip(edge, 0, 1)
    radial_v = speed * x / r
    doppler = C / (C + radial_v)                           # >1 подъезжает, <1 уезжает

    noise = rng.standard_normal(n)
    # шины: низкий шорох слышен всегда, яркий — только вблизи (воздух глушит высокие)
    low = sosfilt(sos('lowpass', 380 if kind != 'truck' else 260), noise)
    mid = sosfilt(sos('bandpass', [420, 1500]), noise)
    hiss = sosfilt(sos('bandpass', [1500, 5000]), noise)
    tyres = (1.0 * low * closeness ** 0.2 + 0.55 * mid * closeness ** 1.0 + 0.22 * hiss * closeness ** 2.2)
    if kind == 'truck':
        tyres = 1.25 * tyres + 0.8 * sosfilt(sos('bandpass', [70, 200]), rng.standard_normal(n))

    # мотор: гармоники с эффектом Доплера
    f0 = {'truck': rng.uniform(38, 50), 'moto': rng.uniform(120, 160), 'car': rng.uniform(60, 85)}[kind]
    phase = 2 * np.pi * np.cumsum(f0 * doppler) / SR
    harm_w = {'truck': [1, .8, .6, .45, .3, .2], 'moto': [1, .7, .5, .4, .3, .25, .2],
              'car': [1, .5, .3, .15]}[kind]
    engine = sum(w * np.sin(k * phase + rng.uniform(0, 6.28)) for k, w in enumerate(harm_w, 1))
    engine *= {'truck': 0.22, 'moto': 0.16, 'car': 0.07}[kind]
    engine = sosfilt(sos('lowpass', 900 if kind == 'moto' else 450), engine)

    sig = (tyres * 0.5 + engine) * amp

    # гудок — примерно у каждой третьей машины, пока она подъезжает
    if rng.random() < 0.33:
        sig += horn(t, doppler, closeness, kind, loud)

    # стерео: машина проезжает из одной стороны в другую (равномощная панорама)
    pan = direction * x / r * 0.85
    ang = (pan + 1) * np.pi / 4
    lr = np.vstack([sig * np.cos(ang), sig * np.sin(ang)])
    add_wrapped(lr, int((t_center - half) * SR))


def horn(t, doppler, closeness, kind, loud):
    n = len(t)
    style = 'air' if kind == 'truck' else rng.choice(['beep1', 'beep2', 'beep3', 'long'])
    t0 = rng.uniform(-1.6, 0.1)                            # когда сигналит (до точки проезда)
    patterns = {'beep1': [(0, .2)], 'beep2': [(0, .15), (.24, .15)],
                'beep3': [(0, .1), (.17, .1), (.34, .3)], 'long': [(0, rng.uniform(.7, 1.2))],
                'air': [(0, rng.uniform(1.0, 1.6))]}[style]
    env = np.zeros(n)
    for off, ln in patterns:
        a, b = t0 + off, t0 + off + ln
        m = (t >= a) & (t < b)
        local = np.minimum((t[m] - a) / 0.015, 1) * np.minimum((b - t[m]) / 0.03, 1)
        env[m] = np.maximum(env[m], local)
    if style == 'air':
        base, ratios, shape = rng.uniform(170, 200), [1, 1.26, 1.5], 'saw'
    else:
        base, ratios, shape = rng.uniform(390, 470) * (1.3 if kind == 'moto' else 1), [1, 1.25], 'square'
    phase = 2 * np.pi * np.cumsum(base * doppler) / SR
    tone = np.zeros(n)
    for k in ratios:
        p = (k * phase) % (2 * np.pi)
        tone += np.sign(np.sin(p)) if shape == 'square' else (p / np.pi - 1)
    tone = sosfilt(sos('bandpass', [300, 2600] if shape == 'square' else [150, 1600]), tone)
    vol = 0.13 if style == 'air' else 0.1
    return tone * env * vol * loud * closeness ** 0.9 * 3


# ---- 2. Поток машин в обе стороны ----
t = rng.uniform(0, 3)
while t < LENGTH:
    roll = rng.random()
    kind = 'truck' if roll < 0.2 else 'moto' if roll < 0.3 else 'car'
    vehicle_pass(t, kind, 1 if rng.random() < 0.5 else -1)
    # иногда машины идут парой, иногда — пауза
    t += rng.choice([rng.uniform(0.8, 1.6), rng.uniform(2.5, 5.5), rng.uniform(5, 8)], p=[0.25, 0.55, 0.2])

# ---- 3. Сведение: мягкий компрессор/лимитер и нормализация ----
out = sosfiltfilt(sos('highpass', 70), out)
# мягкая компрессия: сглаживаем разницу между тихими паузами и громкими проездами
env = np.sqrt(sosfiltfilt(sos('lowpass', 3, order=1), np.mean(out ** 2, axis=0)) + 1e-12)
ref = np.median(env)
gain = np.where(env > ref, (env / ref) ** (-0.45), 1.0)
out *= gain
rms = np.sqrt(np.mean(out ** 2))
out *= 10 ** (-19 / 20) / rms                       # средняя громкость около -19 dBFS
out = np.tanh(out * 1.3) / 1.3                       # мягкое ограничение пиков
out *= 0.95 / max(1e-9, np.max(np.abs(out)))
print('peak', np.max(np.abs(out)), 'rms dBFS', 20 * np.log10(np.sqrt(np.mean(out ** 2))))

dst = sys.argv[1] if len(sys.argv) > 1 else 'menu.mp3'
with tempfile.NamedTemporaryFile(suffix='.wav') as tmp:
    wavfile.write(tmp.name, SR, (out.T * 32767).astype(np.int16))
    if dst.endswith('.wav'):
        subprocess.run(['cp', tmp.name, dst], check=True)
    else:
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', tmp.name, '-c:a', 'libmp3lame', '-b:a', '128k', dst], check=True)
print('saved', dst)
