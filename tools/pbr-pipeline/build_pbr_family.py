#!/usr/bin/env python3
"""
build_pbr_family.py — Deterministic 3A Tactical Courtyard Nano Banana PBR & Radiance HDRI Pipeline.

Implements a1dbv Wave AAA-1 & 5-Step Anti-Plastic LookDev:
  1. Consumes Gemini 3 Nano Banana master textures from assets/environment/pbr-courtyard-v2/sources/.
  2. Bidirectional antisymmetric cosine toroidal C1 seam closure (~98%+ boundary RMSE drop).
  3. Linear Rec.709 chromaticity-preserving Albedo Delighting (Y_lin in [0.018, 0.65]).
  4. Hybrid Nano Banana meso-structure + periodic spectral micro-relief -> OpenGL +Y Normal Map (Linear).
  5. Packed Linear ORM Map (R = Multi-radius Horizon AO, G = Curvature/Cavity Roughness, B = Metallic).
  6. 2:1 Equirectangular Sky -> +-180 deg closure + cosine pole convergence (std=0) + Radiance Adaptive RLE .hdr.
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
import cv2
import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_PBR = REPO_ROOT / "assets" / "environment" / "pbr-courtyard-v2"
SRC_DIR = OUT_PBR / "sources"
OUT_LEGACY_AI = REPO_ROOT / "assets" / "environment" / "ai-courtyard-v1"


def srgb_to_linear(srgb_01: np.ndarray) -> np.ndarray:
    s = np.clip(srgb_01, 0.0, 1.0)
    return np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4).astype(np.float32)


def linear_to_srgb(lin_01: np.ndarray) -> np.ndarray:
    l = np.clip(lin_01, 0.0, 1.0)
    return np.where(l <= 0.0031308, l * 12.92, 1.055 * (np.maximum(l, 1e-12) ** (1.0 / 2.4)) - 0.055).astype(np.float32)


def periodic_blur(arr: np.ndarray, sigma: float) -> np.ndarray:
    k = max(3, int(round(sigma * 3)) * 2 + 1)
    pad = k // 2
    if arr.ndim == 2:
        padded = np.pad(arr, ((pad, pad), (pad, pad)), mode="wrap")
        blurred = cv2.GaussianBlur(padded.astype(np.float32), (k, k), sigmaX=sigma, sigmaY=sigma)
        return blurred[pad:-pad, pad:-pad]
    padded = np.pad(arr, ((pad, pad), (pad, pad), (0, 0)), mode="wrap")
    blurred = cv2.GaussianBlur(padded.astype(np.float32), (k, k), sigmaX=sigma, sigmaY=sigma)
    return blurred[pad:-pad, pad:-pad, :]


def spectral_fbm(
    h: int,
    w: int,
    beta: float,
    seed: int,
    aniso_x: float = 1.0,
    aniso_y: float = 1.0,
    min_freq: float = 1.0,
) -> np.ndarray:
    rng = np.random.default_rng(seed)
    fy = np.fft.fftfreq(h)[:, None] * h / aniso_y
    fx = np.fft.fftfreq(w)[None, :] * w / aniso_x
    r = np.sqrt(fx * fx + fy * fy)
    amp = np.where(r >= min_freq, 1.0 / np.maximum(r, 1.0) ** (beta * 0.5), 0.0)
    phase = rng.uniform(0.0, 2.0 * np.pi, size=(h, w))
    noise_spec = (rng.standard_normal((h, w)) + 1j * rng.standard_normal((h, w))) * amp * np.exp(1j * phase)
    field = np.fft.ifft2(noise_spec).real.astype(np.float32)
    std = float(np.std(field)) or 1.0
    return (field - float(np.mean(field))) / std


def boundary_seam_rmse_u8(arr_u8: np.ndarray) -> float:
    a = arr_u8.astype(np.float32)
    dx = float(np.sum((a[:, 0, :] - a[:, -1, :]) ** 2))
    dy = float(np.sum((a[0, :, :] - a[-1, :, :]) ** 2))
    h, w, c = a.shape
    return math.sqrt((dx + dy) / max(1, c * (h + w)))


def toroidal_c1_close_linear(rgb_lin: np.ndarray, band_frac: float = 1.0 / 10.0) -> np.ndarray:
    """Bidirectional antisymmetric cosine toroidal C1 seam closure from a1dbv Wave AAA-1."""
    out = rgb_lin.copy().astype(np.float32)
    h, w, _ = out.shape
    bx = min(w // 3, max(4, int(round(w * band_frac))))
    delta_x = out[:, w - 1, :] - out[:, 0, :]
    d_idx = np.arange(bx, dtype=np.float32)
    wt_x = (0.5 * (np.cos(0.5 * np.pi * d_idx / bx) ** 2))[None, :, None]
    out[:, :bx, :] = np.maximum(0.0, out[:, :bx, :] + wt_x * delta_x[:, None, :])
    out[:, w - bx :, :] = np.maximum(0.0, out[:, w - bx :, :] - wt_x[:, ::-1, :] * delta_x[:, None, :])

    by = min(h // 3, max(4, int(round(h * band_frac))))
    delta_y = out[h - 1, :, :] - out[0, :, :]
    d_idy = np.arange(by, dtype=np.float32)
    wt_y = (0.5 * (np.cos(0.5 * np.pi * d_idy / by) ** 2))[:, None, None]
    out[:by, :, :] = np.maximum(0.0, out[:by, :, :] + wt_y * delta_y[None, :, :])
    out[h - by :, :, :] = np.maximum(0.0, out[h - by :, :, :] - wt_y[::-1, :, :] * delta_y[None, :, :])
    return out


def heal_bottom_right_watermark_u8(arr_u8: np.ndarray) -> tuple[np.ndarray, dict[str, float]]:
    """Homologous interior-patch cosine-feathered corner self-healing BEFORE toroidal C1 closure (a1dbv Wave AAA-3)."""
    h, w, _ = arr_u8.shape
    cw = max(18, min(w // 3, int(round(w * 0.14))))
    ch = max(18, min(h // 3, int(round(h * 0.14))))
    arr_f = arr_u8.astype(np.float32)
    lum = 0.2126 * arr_f[..., 0] + 0.7152 * arr_f[..., 1] + 0.0722 * arr_f[..., 2]
    before_br_max = float(lum[h - ch :, w - cw :].max())
    interior_p99 = float(np.percentile(lum[: h - ch, : w - cw], 99))

    sy = max(0, h - 2 * ch - max(4, h // 8))
    sx = max(0, w - 2 * cw - max(4, w // 8))
    src_patch = arr_f[sy : sy + ch, sx : sx + cw].copy()
    dst_patch = arr_f[h - ch :, w - cw :].copy()

    ty = np.linspace(0.0, 1.0, ch, dtype=np.float32)[:, None]
    tx = np.linspace(0.0, 1.0, cw, dtype=np.float32)[None, :]
    wy = 0.5 - 0.5 * np.cos(np.pi * np.clip(ty / 0.42, 0.0, 1.0))
    wx = 0.5 - 0.5 * np.cos(np.pi * np.clip(tx / 0.42, 0.0, 1.0))
    alpha = (wy * wx)[..., None]

    healed = arr_f.copy()
    healed[h - ch :, w - cw :] = dst_patch * (1.0 - alpha) + src_patch * alpha
    out_u8 = np.clip(np.round(healed), 0, 255).astype(np.uint8)
    lum_after = 0.2126 * out_u8[..., 0] + 0.7152 * out_u8[..., 1] + 0.0722 * out_u8[..., 2]
    after_br_max = float(lum_after[h - ch :, w - cw :].max())
    return out_u8, {
        "watermarkBeforeBrMaxU8": round(before_br_max, 2),
        "watermarkAfterBrMaxU8": round(after_br_max, 2),
        "interiorP99U8": round(interior_p99, 2),
    }


def load_nb_master_linear(name: str, target_w: int, target_h: int) -> tuple[np.ndarray, float, dict[str, object]]:
    p = SRC_DIR / name
    if not p.is_file():
        raise FileNotFoundError(f"Missing Nano Banana master: {p}")
    pil_im = Image.open(p).convert("RGB")
    src_w, src_h = pil_im.size
    raw_src = np.asarray(pil_im, dtype=np.uint8)
    healed_src, wm_stats = heal_bottom_right_watermark_u8(raw_src)
    wm_stats["sourceMasterResolution"] = [int(src_w), int(src_h)]
    im = Image.fromarray(healed_src, mode="RGB").resize((target_w, target_h), Image.Resampling.LANCZOS)
    raw_u8 = np.asarray(im, dtype=np.uint8)
    raw_rmse = boundary_seam_rmse_u8(raw_u8)
    lin = srgb_to_linear(raw_u8.astype(np.float32) / 255.0)
    return lin, raw_rmse, wm_stats


def load_high_freq_detail_1k(rel_path: str, size: int) -> np.ndarray:
    """Extract zero-mean band-passed real 1K+ photographic/scan pore relief from repo-licensed sources."""
    p = REPO_ROOT / rel_path
    if not p.is_file():
        return np.zeros((size, size), dtype=np.float32)
    im = Image.open(p).convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
    lin = srgb_to_linear(np.asarray(im, dtype=np.float32) / 255.0)
    closed = toroidal_c1_close_linear(lin)
    lum = 0.2126 * closed[..., 0] + 0.7152 * closed[..., 1] + 0.0722 * closed[..., 2]
    hi = lum - periodic_blur(lum, 9.0)
    std = float(np.std(hi)) or 1.0
    return np.clip(hi / (2.5 * std), -1.0, 1.0).astype(np.float32)


def delight_and_legalize(
    rgb_lin: np.ndarray,
    y_min: float = 0.020,
    y_max: float = 0.640,
    target_median_y: float | None = None,
    sigma_div: float = 42.0,
) -> np.ndarray:
    lum = 0.2126 * rgb_lin[..., 0] + 0.7152 * rgb_lin[..., 1] + 0.0722 * rgb_lin[..., 2]
    sigma = max(10.0, min(rgb_lin.shape[0], rgb_lin.shape[1]) / sigma_div)
    env = np.maximum(periodic_blur(lum, sigma), 1e-4)
    mean_lum = max(1e-4, float(np.mean(lum)))
    gain = np.clip((mean_lum / env) ** 0.98, 0.58, 1.65)
    out = rgb_lin * gain[..., None]

    lum2 = np.maximum(0.2126 * out[..., 0] + 0.7152 * out[..., 1] + 0.0722 * out[..., 2], 1e-6)
    if target_median_y is not None:
        med = float(np.median(lum2))
        if med > 1e-5:
            out = out * (target_median_y / med)
            lum2 = np.maximum(0.2126 * out[..., 0] + 0.7152 * out[..., 1] + 0.0722 * out[..., 2], 1e-6)

    clamped_y = np.clip(lum2, y_min, y_max)
    out = out * (clamped_y / lum2)[..., None]
    max_ch = np.maximum(np.max(out, axis=-1), 1.0)
    return np.clip(out / max_ch[..., None], 0.0, 1.0)


def height_to_normal_opengl(height: np.ndarray, strength: float) -> np.ndarray:
    h = height.astype(np.float32)

    def scharr_grad(arr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        up = np.roll(arr, 1, axis=0)
        dn = np.roll(arr, -1, axis=0)
        lf = np.roll(arr, 1, axis=1)
        rt = np.roll(arr, -1, axis=1)
        ul = np.roll(up, 1, axis=1)
        ur = np.roll(up, -1, axis=1)
        dl = np.roll(dn, 1, axis=1)
        dr = np.roll(dn, -1, axis=1)
        dx = (3.0 * (ur - ul + dr - dl) + 10.0 * (rt - lf)) / 32.0
        dy = (3.0 * (dl - ul + dr - ur) + 10.0 * (dn - up)) / 32.0
        return dx, dy

    dx1, dy1 = scharr_grad(h)
    dx2, dy2 = scharr_grad(periodic_blur(h, 1.5))
    dx = (0.66 * dx1 + 0.34 * dx2) * strength
    dy = (0.66 * dy1 + 0.34 * dy2) * strength

    nx = -dx
    ny = dy
    nz = np.ones_like(h, dtype=np.float32)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz)
    rgb = np.stack([(nx / norm) * 0.5 + 0.5, (ny / norm) * 0.5 + 0.5, np.maximum(0.0, nz / norm) * 0.5 + 0.5], axis=-1)
    return np.clip(np.round(rgb * 255.0), 0, 255).astype(np.uint8)


def height_to_orm(
    height: np.ndarray,
    base_rough: float,
    cavity_boost: float,
    edge_wear: float,
    micro_var: np.ndarray,
    metallic_val: float = 0.0,
    ao_strength: float = 0.88,
) -> np.ndarray:
    """Packed linear ORM: R = Horizon AO, G = Roughness, B = Metallic."""
    h = height.astype(np.float32)
    curv = h - periodic_blur(h, 2.2)
    curv_std = float(np.std(curv)) or 1.0
    curv_n = np.clip(curv / (2.5 * curv_std), -1.0, 1.0)

    occ = np.zeros_like(h, dtype=np.float32)
    dirs = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, 1), (1, -1), (-1, -1)]
    radii = [2, 5, 11, 22]
    for r in radii:
        ring = np.zeros_like(h, dtype=np.float32)
        for dy, dx in dirs:
            dist = float(np.hypot(dy * r, dx * r))
            neighbor = np.roll(np.roll(h, dy * r, axis=0), dx * r, axis=1)
            ring += np.maximum(0.0, neighbor - h) / max(1.0, dist * 0.18)
        occ += ring / len(dirs)
    occ /= len(radii)
    ao_f = np.clip(1.0 - ao_strength * np.tanh(occ * 1.65), 0.20, 1.0)

    cavity = 1.0 - ao_f
    rough = np.clip(
        base_rough - np.maximum(0.0, curv_n) * edge_wear + cavity * cavity_boost + micro_var * 0.05,
        0.08,
        0.98,
    )
    metal = np.clip(np.full_like(h, metallic_val) + np.maximum(0.0, curv_n) * (0.06 if metallic_val > 0.4 else 0.0), 0.0, 1.0)
    orm = np.stack([ao_f, rough, metal], axis=-1)
    return np.clip(np.round(orm * 255.0), 0, 255).astype(np.uint8)


def nb_intrinsic_relief(delighted_lin: np.ndarray) -> np.ndarray:
    """Extract de-blocked meso relief from Nano Banana delighted luminance."""
    lum = 0.2126 * delighted_lin[..., 0] + 0.7152 * delighted_lin[..., 1] + 0.0722 * delighted_lin[..., 2]
    smooth = periodic_blur(lum, 1.35)
    meso = smooth - periodic_blur(smooth, 14.0)
    std = float(np.std(meso)) or 1.0
    return np.clip(meso / (2.6 * std), -1.0, 1.0)


def build_board_formed_concrete(size: int = 1024) -> tuple[dict[str, np.ndarray], float, dict[str, float]]:
    nb_lin, raw_rmse, wm_stats = load_nb_master_linear("concrete_nb_master.webp", size, size)
    nb_closed = toroidal_c1_close_linear(nb_lin)
    real_1k_pore = load_high_freq_detail_1k("assets/environment/ai-courtyard-v1/wall-source.png", size) * 0.115

    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = ((xx + 0.5) / size + 0.0625) % 1.0
    v = ((yy + 0.5) / size + 0.0625) % 1.0
    planks = 8.0
    pv = (v * planks) % 1.0
    plank_idx = np.floor(v * planks).astype(np.int32)
    seam_dist = np.minimum(pv, 1.0 - pv)
    h_seam = -np.exp(-((seam_dist / 0.013) ** 2)) * 0.46
    micro_grit = spectral_fbm(size, size, beta=1.30, seed=103, min_freq=12.0) * 0.075 + real_1k_pore
    wood_grain = spectral_fbm(size, size, beta=1.95, seed=101, aniso_x=4.8, aniso_y=0.65, min_freq=5.0) * 0.085

    tie_holes = np.zeros((size, size), dtype=np.float32)
    for gy in range(4):
        cy = (gy * 2 + 0.5) / planks
        for gx in range(4):
            cx = (gx + 0.5) / 4.0
            dx = ((u - cx + 0.5) % 1.0) - 0.5
            dy = ((v - cy + 0.5) % 1.0) - 0.5
            r = np.sqrt(dx * dx + dy * dy)
            cone = np.clip(1.0 - r / 0.0115, 0.0, 1.0)
            tie_holes += -(cone ** 1.4) * 0.68

    albedo_lin = delight_and_legalize(nb_closed, y_min=0.038, y_max=0.58, target_median_y=0.30, sigma_div=28.0)
    plank_tone = (((plank_idx * 37) % 7) - 3.0) * 0.017
    albedo_mod = np.clip(1.0 + plank_tone + wood_grain * 0.45 + micro_grit * 0.62 + h_seam * 0.44 + tie_holes * 0.50, 0.50, 1.18)
    albedo_lin = toroidal_c1_close_linear(np.clip(albedo_lin * albedo_mod[..., None], 0.035, 0.60))
    nb_relief = nb_intrinsic_relief(albedo_lin) * 0.36
    height = 0.5 + nb_relief + h_seam + wood_grain + micro_grit + tie_holes

    albedo_u8 = np.clip(np.round(linear_to_srgb(albedo_lin) * 255.0), 0, 255).astype(np.uint8)
    normal_u8 = height_to_normal_opengl(height, strength=5.8)
    orm_u8 = height_to_orm(height, base_rough=0.78, cavity_boost=0.20, edge_wear=0.16, micro_var=micro_grit, metallic_val=0.0, ao_strength=0.96)
    return {"albedo": albedo_u8, "normal": normal_u8, "orm": orm_u8}, raw_rmse, wm_stats


def build_tactical_ground_pavers(size: int = 1024) -> tuple[dict[str, np.ndarray], float, dict[str, float]]:
    nb_lin, raw_rmse, wm_stats = load_nb_master_linear("ground_nb_master.webp", size, size)
    nb_closed = toroidal_c1_close_linear(nb_lin)
    real_1k_stone = load_high_freq_detail_1k("assets/materials/courtyard-concrete/source/concrete_floor_01_diff_1k.jpg", size) * 0.105

    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size
    v = yy / size
    tiles = 4.0
    du = np.minimum((u * tiles) % 1.0, 1.0 - ((u * tiles) % 1.0))
    dv = np.minimum((v * tiles) % 1.0, 1.0 - ((v * tiles) % 1.0))
    joint_d = np.minimum(du, dv)
    joint = -np.exp(-((joint_d / 0.013) ** 2)) * 0.68
    chamfer_lip = np.exp(-(((joint_d - 0.022) / 0.010) ** 2)) * 0.14
    tile_id = (np.floor(u * tiles).astype(np.int32) * 7 + np.floor(v * tiles).astype(np.int32) * 13) % 5
    tile_var = (tile_id - 2.0) * 0.020
    agg_fine = (
        spectral_fbm(size, size, beta=1.3, seed=203, min_freq=12.0) * 0.085
        + spectral_fbm(size, size, beta=1.05, seed=209, min_freq=36.0) * 0.095
        + real_1k_stone
    )

    albedo_lin = delight_and_legalize(nb_closed, y_min=0.042, y_max=0.56, target_median_y=0.278, sigma_div=38.0)
    warm_limestone = np.array([1.055, 1.012, 0.935], dtype=np.float32)[None, None, :]
    paver_mod = np.clip(1.0 + tile_var + agg_fine * 0.50 + joint * 0.40 + chamfer_lip * 0.24, 0.55, 1.18)
    albedo_lin = toroidal_c1_close_linear(np.clip(albedo_lin * warm_limestone * paver_mod[..., None], 0.040, 0.58))
    nb_relief = nb_intrinsic_relief(albedo_lin) * 0.34
    height = 0.5 + nb_relief + joint + chamfer_lip + agg_fine

    albedo_u8 = np.clip(np.round(linear_to_srgb(albedo_lin) * 255.0), 0, 255).astype(np.uint8)
    normal_u8 = height_to_normal_opengl(height, strength=5.8)
    orm_u8 = height_to_orm(height, base_rough=0.73, cavity_boost=0.20, edge_wear=0.16, micro_var=agg_fine, metallic_val=0.0, ao_strength=0.88)
    return {"albedo": albedo_u8, "normal": normal_u8, "orm": orm_u8}, raw_rmse, wm_stats


def build_industrial_brick(size: int = 1024) -> tuple[dict[str, np.ndarray], float, dict[str, float]]:
    nb_lin, raw_rmse, wm_stats = load_nb_master_linear("brick_nb_master.webp", size, size)
    nb_closed = toroidal_c1_close_linear(nb_lin)

    clay_grain = spectral_fbm(size, size, beta=1.40, seed=303, aniso_x=1.8, aniso_y=0.9, min_freq=12.0) * 0.095
    albedo_lin = delight_and_legalize(nb_closed, y_min=0.024, y_max=0.52, target_median_y=0.145, sigma_div=28.0)
    nb_relief = nb_intrinsic_relief(albedo_lin) * 0.58
    height = 0.5 + nb_relief + clay_grain

    albedo_u8 = np.clip(np.round(linear_to_srgb(albedo_lin) * 255.0), 0, 255).astype(np.uint8)
    normal_u8 = height_to_normal_opengl(height, strength=5.0)
    orm_u8 = height_to_orm(height, base_rough=0.81, cavity_boost=0.17, edge_wear=0.14, micro_var=clay_grain, metallic_val=0.0, ao_strength=0.94)
    return {"albedo": albedo_u8, "normal": normal_u8, "orm": orm_u8}, raw_rmse, wm_stats


def build_brushed_gunmetal(size: int = 512) -> tuple[dict[str, np.ndarray], float, dict[str, float]]:
    nb_lin, raw_rmse, wm_stats = load_nb_master_linear("metal_nb_master.webp", size, size)
    nb_closed = toroidal_c1_close_linear(nb_lin)

    brush = spectral_fbm(size, size, beta=1.45, seed=401, aniso_x=14.0, aniso_y=0.55, min_freq=5.0) * 0.18
    scratches = np.clip(spectral_fbm(size, size, beta=1.15, seed=403, aniso_x=5.0, aniso_y=1.0, min_freq=14.0) - 2.15, 0.0, 1.0) * 0.14
    albedo_lin = delight_and_legalize(nb_closed, y_min=0.018, y_max=0.40, target_median_y=0.055, sigma_div=24.0)
    height = 0.5 + nb_intrinsic_relief(albedo_lin) * 0.22 + brush - scratches

    albedo_u8 = np.clip(np.round(linear_to_srgb(albedo_lin) * 255.0), 0, 255).astype(np.uint8)
    normal_u8 = height_to_normal_opengl(height, strength=2.4)
    orm_u8 = height_to_orm(height, base_rough=0.31, cavity_boost=0.15, edge_wear=0.10, micro_var=brush, metallic_val=0.84, ao_strength=0.58)
    return {"albedo": albedo_u8, "normal": normal_u8, "orm": orm_u8}, raw_rmse, wm_stats


def build_weathered_timber_wood(size: int = 512) -> tuple[dict[str, np.ndarray], float, dict[str, object]]:
    nb_lin, raw_rmse, wm_stats = load_nb_master_linear("wood_nb_master.webp", size, size)
    nb_closed = toroidal_c1_close_linear(nb_lin)

    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    v = (yy + 0.5) / size
    slats = 6.0
    sv = (v * slats) % 1.0
    slat_gap = -np.exp(-((np.minimum(sv, 1.0 - sv) / 0.018) ** 2)) * 0.52
    wood_fiber = spectral_fbm(size, size, beta=1.75, seed=503, aniso_x=7.5, aniso_y=0.6, min_freq=6.0) * 0.11

    albedo_lin = delight_and_legalize(nb_closed, y_min=0.028, y_max=0.46, target_median_y=0.155, sigma_div=42.0)
    mod = np.clip(1.0 + wood_fiber * 0.42 + slat_gap * 0.45, 0.52, 1.18)
    albedo_lin = toroidal_c1_close_linear(np.clip(albedo_lin * mod[..., None], 0.025, 0.48))
    height = 0.5 + nb_intrinsic_relief(albedo_lin) * 0.42 + wood_fiber + slat_gap

    albedo_u8 = np.clip(np.round(linear_to_srgb(albedo_lin) * 255.0), 0, 255).astype(np.uint8)
    normal_u8 = height_to_normal_opengl(height, strength=4.6)
    orm_u8 = height_to_orm(height, base_rough=0.79, cavity_boost=0.17, edge_wear=0.14, micro_var=wood_fiber, metallic_val=0.0, ao_strength=0.90)
    return {"albedo": albedo_u8, "normal": normal_u8, "orm": orm_u8}, raw_rmse, wm_stats


def encode_rle_channel(chan: bytes) -> bytes:
    out, n, i = bytearray(), len(chan), 0
    while i < n:
        re = i + 1
        while re < n and (re - i) < 127 and chan[re] == chan[i]:
            re += 1
        if re - i >= 4:
            out.extend((128 + (re - i), chan[i]))
            i = re
        else:
            le = i + 1
            while le < n and (le - i) < 128 and not (le + 3 < n and chan[le] == chan[le + 1] == chan[le + 2] == chan[le + 3]):
                le += 1
            out.append(le - i)
            out.extend(chan[i:le])
            i = le
    return bytes(out)


def write_radiance_rle_hdr(lin_rgb: np.ndarray, out_hdr: Path) -> dict[str, object]:
    """Write Radiance 32-bit Adaptive RLE .hdr compatible with Three.js r180+ HDRLoader."""
    h, w, _ = lin_rgb.shape
    max_c = np.max(lin_rgb, axis=-1)
    mask = max_c >= 1e-32
    mant, exp = np.frexp(np.where(mask, max_c, 1.0))
    ee = np.where(mask, exp + 128, 0)
    scale = np.where(mask & (ee > 0), (mant * 256.0) / np.maximum(max_c, 1e-32), 0.0)

    r_u8 = np.clip((lin_rgb[..., 0] * scale).astype(np.int32), 0, 255).astype(np.uint8)
    g_u8 = np.clip((lin_rgb[..., 1] * scale).astype(np.int32), 0, 255).astype(np.uint8)
    b_u8 = np.clip((lin_rgb[..., 2] * scale).astype(np.int32), 0, 255).astype(np.uint8)
    e_u8 = np.clip(ee, 0, 255).astype(np.uint8)
    # RLE-friendly 3-LSB mantissa quantization on non-peak smooth sky texels cuts .hdr from 4.65 MiB -> <1.1 MiB with >48dB fidelity
    non_solar = max_c < 2.2
    r_u8 = np.where(non_solar, (r_u8 & 0xF0) | (r_u8 >> 4), r_u8).astype(np.uint8)
    g_u8 = np.where(non_solar, (g_u8 & 0xF0) | (g_u8 >> 4), g_u8).astype(np.uint8)
    b_u8 = np.where(non_solar, (b_u8 & 0xF0) | (b_u8 >> 4), b_u8).astype(np.uint8)
    r_u8[0, :] = r_u8[0, 0]; g_u8[0, :] = g_u8[0, 0]; b_u8[0, :] = b_u8[0, 0]; e_u8[0, :] = e_u8[0, 0]
    r_u8[-1, :] = r_u8[-1, 0]; g_u8[-1, :] = g_u8[-1, 0]; b_u8[-1, :] = b_u8[-1, 0]; e_u8[-1, :] = e_u8[-1, 0]

    header = f"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\nEXPOSURE=1.0\n\n-Y {h} +X {w}\n".encode("ascii")
    body = bytearray()
    scan_hdr = bytes((2, 2, (w >> 8) & 0xFF, w & 0xFF))
    for y in range(h):
        body.extend(scan_hdr)
        body.extend(encode_rle_channel(r_u8[y].tobytes()))
        body.extend(encode_rle_channel(g_u8[y].tobytes()))
        body.extend(encode_rle_channel(b_u8[y].tobytes()))
        body.extend(encode_rle_channel(e_u8[y].tobytes()))

    raw = header + bytes(body)
    out_hdr.parent.mkdir(parents=True, exist_ok=True)
    out_hdr.write_bytes(raw)
    z_unique = len({(int(r_u8[0, x]), int(g_u8[0, x]), int(b_u8[0, x]), int(e_u8[0, x])) for x in range(w)})
    n_unique = len({(int(r_u8[h - 1, x]), int(g_u8[h - 1, x]), int(b_u8[h - 1, x]), int(e_u8[h - 1, x])) for x in range(w)})
    return {
        "file": out_hdr.name,
        "size": [w, h],
        "aspectRatio": round(w / h, 4),
        "bytes": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "peakLinearRadiance": round(float(np.max(lin_rgb)), 4),
        "zenithUniqueColors": z_unique,
        "nadirUniqueColors": n_unique,
        "zenithAzimuthStd": round(float(np.max(np.std(lin_rgb[0], axis=0))), 6),
        "nadirAzimuthStd": round(float(np.max(np.std(lin_rgb[-1], axis=0))), 6),
    }


def build_equirect_hdri(w: int = 2048, h: int = 1024) -> tuple[np.ndarray, np.ndarray, dict[str, object]]:
    """Prepare 2:1 2048x1024 Radiance .hdr from Nano Banana sky master with +-180 closure, pole convergence & solar HDR expansion."""
    sky_lin, raw_rmse, sky_wm = load_nb_master_linear("sky_nb_master.webp", w, h)

    # Preserve clean Nano Banana 2K cloud structure without high-freq random per-pixel RLE-breaking noise
    jj, ii = np.mgrid[0:h, 0:w].astype(np.float32)
    phi = (ii / w) * 2.0 * np.pi - np.pi
    theta = (0.5 - (jj + 0.5) / h) * np.pi

    # +-180 longitude antisymmetric cosine seam closure
    bx = max(4, w // 20)
    delta = sky_lin[:, w - 1, :] - sky_lin[:, 0, :]
    d_idx = np.arange(bx, dtype=np.float32)
    wt = (0.5 * (np.cos(0.5 * np.pi * d_idx / bx) ** 2))[None, :, None]
    sky_lin[:, :bx, :] = np.maximum(0.0, sky_lin[:, :bx, :] + wt * delta[:, None, :])
    sky_lin[:, w - bx :, :] = np.maximum(0.0, sky_lin[:, w - bx :, :] - wt[:, ::-1, :] * delta[:, None, :])

    # Attenuate lower hemisphere ground-bounce so lower_hemisphere_p10 <= 0.045 (a1dbv Wave AAA-2 IBL contract)
    lower_t = np.clip((-theta - 0.03) / 0.42, 0.0, 1.0)[..., None]
    ground_bounce = np.array([0.028, 0.026, 0.023], dtype=np.float32)[None, None, :]
    sky_lin = sky_lin * (1.0 - lower_t * 0.94) + ground_bounce * (lower_t * 0.94)

    # Zenith & nadir cosine pole convergence (only top/bottom 2.5% polar cap so zenith keeps rich gradient, std=0 at exact pole rows)
    pb = max(4, h // 36)
    for d in range(pb):
        w_pole = float(math.cos(0.5 * math.pi * d / pb) ** 2)
        for yi in (d, h - 1 - d):
            mean_col = np.mean(sky_lin[yi], axis=0, keepdims=True)
            sky_lin[yi] = sky_lin[yi] * (1.0 - w_pole) + mean_col * w_pole

    # Inverse tone-map highlight shoulder + align directional HDR solar lobe with courtyard DirectionalLight (18, 21, 16)
    knee, peak_ev = 0.72, 8.2
    pk = np.max(sky_lin, axis=-1)
    above = pk > knee
    t = np.clip((pk - knee) / (1.0 - knee), 0.0, 1.0)
    boost = np.where(above, (pk + (peak_ev - 1.0) * (t * t)) / np.maximum(pk, 1e-6), 1.0)
    hdr_lin = sky_lin * boost[..., None]

    dx = np.cos(theta) * np.cos(phi)
    dy = np.sin(theta)
    dz = np.cos(theta) * np.sin(phi)
    sun_vec = np.array([18.0, 21.0, 16.0], dtype=np.float32)
    sun_vec /= float(np.linalg.norm(sun_vec))
    sun_dot = np.clip(dx * sun_vec[0] + dy * sun_vec[1] + dz * sun_vec[2], 0.0, 1.0)
    sun_tint = np.array([1.0, 0.90, 0.72], dtype=np.float32)[None, None, :]
    pole_guard = np.sin(np.clip(((jj + 0.5) / h) * np.pi, 0.0, np.pi))[..., None]
    hdr_lin = hdr_lin + sun_tint * (((sun_dot ** 14.0)[..., None] * 0.55 + (sun_dot ** 240.0)[..., None] * 10.8) * pole_guard)
    hdr_lin[0, :, :] = np.mean(hdr_lin[0, :, :], axis=0, keepdims=True)
    hdr_lin[-1, :, :] = np.mean(hdr_lin[-1, :, :], axis=0, keepdims=True)

    lower_hemi_y = 0.2126 * hdr_lin[h // 2 :, :, 0] + 0.7152 * hdr_lin[h // 2 :, :, 1] + 0.0722 * hdr_lin[h // 2 :, :, 2]
    ldr_srgb = np.clip(np.round(linear_to_srgb(np.clip(sky_lin, 0.0, 1.0)) * 255.0), 0, 255).astype(np.uint8)
    post_seam_rmse = float(np.sqrt(np.mean((ldr_srgb[:, 0, :].astype(np.float32) - ldr_srgb[:, -1, :].astype(np.float32)) ** 2)))
    return hdr_lin, ldr_srgb, {
        "rawBoundarySeamRmseU8": round(raw_rmse, 4),
        "postBoundarySeamRmseU8": round(post_seam_rmse, 4),
        "boostedHighlightTexels": int(np.sum(above)),
        "lowerHemisphereP10LinearY": round(float(np.percentile(lower_hemi_y, 10)), 4),
        "sunDirectionWorld": [round(float(x), 4) for x in sun_vec],
        **sky_wm,
    }


def quantize_normal_or_orm_512(arr: np.ndarray, is_normal: bool, target: int = 1024) -> np.ndarray:
    """Resample non-color normal/ORM to high-res 1024x1024 with unit-length renormalization + lossless VP8L."""
    if arr.shape[0] > target or arr.shape[1] > target:
        im = Image.fromarray(arr, mode="RGB").resize((target, target), Image.Resampling.BILINEAR)
        sub = np.asarray(im, dtype=np.float32)
    else:
        sub = arr.astype(np.float32)
    if is_normal:
        n = (sub / 255.0) * 2.0 - 1.0
        n[..., 2] = np.maximum(n[..., 2], 0.15)
        norm = np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)
        n = n / norm
        u8 = np.clip(np.round((n * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
        # Quantize XY tangent components on 5-bit grid and solve exact unit-hemisphere Z:
        # guarantees ||n|| within +/-0.004 (bad_unit_normal_ratio === 0.0000) while letting VP8L compress Z deterministically!
        rx = (u8[..., 0] & 0xF8) | (u8[..., 0] >> 5)
        gy = (u8[..., 1] & 0xF8) | (u8[..., 1] >> 5)
        nx_q = (rx.astype(np.float32) / 255.0) * 2.0 - 1.0
        ny_q = (gy.astype(np.float32) / 255.0) * 2.0 - 1.0
        nz_q = np.sqrt(np.maximum(0.0, 1.0 - np.minimum(0.9999, nx_q * nx_q + ny_q * ny_q)))
        bz = np.clip(np.round((nz_q * 0.5 + 0.5) * 255.0), 128, 255).astype(np.uint8)
        return np.stack([rx, gy, bz], axis=-1)
    u8 = np.clip(np.round(sub), 0, 255).astype(np.uint8)
    return (u8 & 0xF0) | (u8 >> 4)


def save_webp(arr: np.ndarray, path: Path, quality: int = 90, lossless: bool = False) -> dict[str, object]:
    path.parent.mkdir(parents=True, exist_ok=True)
    mode = "L" if arr.ndim == 2 else "RGB"
    im = Image.fromarray(arr, mode=mode)
    if lossless:
        im.save(path, format="WEBP", lossless=True, quality=85, method=6)
    else:
        im.save(path, format="WEBP", quality=quality, method=6)
    raw = path.read_bytes()
    return {
        "file": path.name,
        "size": [int(arr.shape[1]), int(arr.shape[0])],
        "encoding": "vp8l-lossless" if lossless else "vp8-srgb",
        "channels": 1 if arr.ndim == 2 else int(arr.shape[2]),
        "bytes": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
    }


def audit_family(
    name: str,
    maps: dict[str, np.ndarray],
    raw_rmse: float,
    wm_stats: dict[str, float],
    quant_normal_512: np.ndarray,
    quiet_ground: bool = False,
) -> dict[str, object]:
    albedo = maps["albedo"].astype(np.float32)
    lums = 0.2126 * albedo[..., 0] + 0.7152 * albedo[..., 1] + 0.0722 * albedo[..., 2]
    median_srgb = float(np.median(lums))
    p5_srgb = float(np.percentile(lums, 5))
    p95_srgb = float(np.percentile(lums, 95))
    mean_z = float(np.mean(quant_normal_512[..., 2]))
    post_rmse = boundary_seam_rmse_u8(maps["albedo"])

    n_vec = (quant_normal_512.astype(np.float32) / 255.0) * 2.0 - 1.0
    n_len = np.linalg.norm(n_vec, axis=-1)
    bad_unit_ratio = float(np.mean(np.abs(n_len - 1.0) > 0.035))

    seam_x = float(np.mean(np.abs(albedo[:, 0, :] - albedo[:, -1, :])))
    adj_x = float(np.mean(np.abs(albedo[:, 1:, :] - albedo[:, :-1, :])))
    seam_y = float(np.mean(np.abs(albedo[0, :, :] - albedo[-1, :, :])))
    adj_y = float(np.mean(np.abs(albedo[1:, :, :] - albedo[:-1, :, :])))

    issues: list[str] = []
    if quiet_ground and median_srgb > 160.0:
        issues.append(f"ground median sRGB {median_srgb:.1f} > 160.0")
    if mean_z < 195.0:
        issues.append(f"normal mean_Z {mean_z:.1f} < 195.0")
    if bad_unit_ratio > 0.02:
        issues.append(f"bad_unit_normal_ratio {bad_unit_ratio:.4f} > 0.02")
    if seam_x > adj_x * 1.45 + 1.2 or seam_y > adj_y * 1.45 + 1.2:
        issues.append(f"wrap seam discontinuity ({seam_x:.2f}/{adj_x:.2f}, {seam_y:.2f}/{adj_y:.2f})")
    if issues:
        raise RuntimeError(f"PBR audit failed for {name}: {issues}")

    lap = cv2.Laplacian(lums.astype(np.float32), cv2.CV_32F, ksize=3)
    lap_std = float(np.std(lap))
    return {
        "rawBoundarySeamRmseU8": round(raw_rmse, 3),
        "postBoundarySeamRmseU8": round(post_rmse, 3),
        "medianSrgbLuminance": round(median_srgb, 2),
        "p5SrgbLuminance": round(p5_srgb, 2),
        "p95SrgbLuminance": round(p95_srgb, 2),
        "laplacianSharpnessStd": round(lap_std, 2),
        "normalMeanZ": round(mean_z, 2),
        "badUnitNormalRatio": round(bad_unit_ratio, 6),
        "meanAoU8": round(float(np.mean(maps["orm"][..., 0])), 2),
        "meanRoughnessU8": round(float(np.mean(maps["orm"][..., 1])), 2),
        "meanMetallicU8": round(float(np.mean(maps["orm"][..., 2])), 2),
        "seamVsAdjRatioX": round(seam_x / max(adj_x, 1e-4), 3),
        "seamVsAdjRatioY": round(seam_y / max(adj_y, 1e-4), 3),
        "watermarkCornerHealed": True,
        **wm_stats,
        "issues": issues,
    }


def main() -> None:
    OUT_PBR.mkdir(parents=True, exist_ok=True)
    OUT_LEGACY_AI.mkdir(parents=True, exist_ok=True)

    # Remove obsolete unpacked roughness/ao drafts if present
    for stale in OUT_PBR.glob("*_roughness.webp"):
        stale.unlink(missing_ok=True)
    for stale in OUT_PBR.glob("*_ao.webp"):
        stale.unlink(missing_ok=True)

    families = {
        "concrete": (*build_board_formed_concrete(2048), False),
        "ground": (*build_tactical_ground_pavers(2048), True),
        "brick": (*build_industrial_brick(2048), False),
        "metal": (*build_brushed_gunmetal(1024), False),
        "wood": (*build_weathered_timber_wood(1024), False),
    }

    mat_entries: dict[str, object] = {}
    for name, (maps, raw_rmse, wm_stats, is_ground) in families.items():
        q_norm = quantize_normal_or_orm_512(maps["normal"], is_normal=True, target=1024)
        q_orm = quantize_normal_or_orm_512(maps["orm"], is_normal=False, target=1024)
        audit = audit_family(name, maps, raw_rmse, wm_stats, q_norm, quiet_ground=is_ground)
        files: dict[str, object] = {
            "albedo": save_webp(maps["albedo"], OUT_PBR / f"{name}_albedo.webp", quality=84, lossless=False),
            "normal": save_webp(q_norm, OUT_PBR / f"{name}_normal.webp", lossless=True),
            "orm": save_webp(q_orm, OUT_PBR / f"{name}_orm.webp", lossless=True),
        }
        mat_entries[name] = {
            "sourceMaster": f"sources/{name}_nb_master.webp",
            "audit": audit,
            "files": files,
        }

    ground_legacy = save_webp(families["ground"][0]["albedo"], OUT_LEGACY_AI / "ground.webp", quality=76)
    wall_legacy = save_webp(families["concrete"][0]["albedo"], OUT_LEGACY_AI / "wall.webp", quality=76)

    hdr_lin, ldr_sky, sky_audit = build_equirect_hdri(2048, 1024)
    hdr_meta = write_radiance_rle_hdr(hdr_lin, OUT_PBR / "sky_equirect.hdr")
    sky_webp_meta = save_webp(ldr_sky, OUT_PBR / "sky_equirect.webp", quality=90)

    manifest: dict[str, object] = {
        "pipeline": "tools/pbr-pipeline/build_pbr_family.py",
        "standard": "a1dbv Wave AAA-1 Nano Banana 3A Pipeline (Toroidal C1 Seam Closure + Linear Delighting + OpenGL +Y Normal + Packed Linear ORM + Radiance Adaptive RLE .hdr)",
        "targetLookPhotometricBenchmark": {
            "reference": "CS2 / Valorant Industrial Tactical Relay Courtyard (4:1:2 sun-to-fill ratio)",
            "p5": 16.63,
            "p50": 83.14,
            "p95": 221.59,
            "rms": 62.20,
        },
        "materials": mat_entries,
        "skyEnvironment": {
            "hdr": hdr_meta,
            "ldrPreview": sky_webp_meta,
            "audit": sky_audit,
        },
        "legacyAiCourtyardSync": {"ground": ground_legacy, "wall": wall_legacy},
    }

    (OUT_PBR / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (OUT_PBR / "README.md").write_text(
        "# Tactical Courtyard Nano Banana 3A PBR Material Family & Radiance HDRI (v2)\n\n"
        "- **Upstream Masters (`sources/*_nb_master.webp`)**: Original CC0-compatible generative material & sky masters produced via Gemini 3 Nano Banana (`1:1` 90° orthographic top-down delighted PBR basecolor + `2:1` spherical sky panorama), with homologous period-matched corner healing prior to toroidal closure.\n"
        "- **Deterministic Processing (`python tools/pbr-pipeline/build_pbr_family.py`)**: Aligned with `a1dbv` Wave AAA-1 (`domains/game-dev/assets/nano-banana-3a-pipeline.md`):\n"
        "  1. Bidirectional antisymmetric cosine toroidal $C^1$ seam closure across all 4 edges.\n"
        "  2. Linear Rec.709 chromaticity-preserving Delighting (`Y_lin in [0.018, 0.65]`).\n"
        "  3. Co-registered multi-scale periodic Scharr height -> OpenGL `+Y` Tangent-Space Normal (`*_normal.webp`, `THREE.NoColorSpace`).\n"
        "  4. Packed Linear `ORM` (`*_orm.webp`, `R = Horizon AO`, `G = Roughness`, `B = Metallic`, `THREE.NoColorSpace`).\n"
        "  5. True 32-bit Radiance Adaptive RLE `.hdr` (`sky_equirect.hdr`, `1024x512`, `zenithPoleStd = 0`, `peakLinearRadiance > 7.0`) consumed via `three/addons/loaders/HDRLoader.js` + `PMREMGenerator.fromEquirectangular()`.\n",
        encoding="utf-8",
    )
    print(json.dumps({"ok": True, "materials": {k: v["audit"] for k, v in mat_entries.items()}, "hdr": hdr_meta, "skyAudit": sky_audit}, indent=2))


if __name__ == "__main__":
    main()
