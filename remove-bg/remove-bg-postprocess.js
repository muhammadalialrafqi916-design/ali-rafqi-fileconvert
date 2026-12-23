export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function smoothstep(edge0, edge1, x) {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function parseHexColor(hex) {
  if (typeof hex !== 'string') return null;
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return [
      parseInt(cleaned[0] + cleaned[0], 16),
      parseInt(cleaned[1] + cleaned[1], 16),
      parseInt(cleaned[2] + cleaned[2], 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [
      parseInt(cleaned.slice(0, 2), 16),
      parseInt(cleaned.slice(2, 4), 16),
      parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  return null;
}

export function resizeMaskBilinear(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) {
    return new Float32Array(src);
  }
  const dst = new Float32Array(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  const maxSx = srcW - 1;
  const maxSy = srcH - 1;

  for (let y = 0; y < dstH; y++) {
    const fy = (y + 0.5) * scaleY - 0.5;
    const cy = fy < 0 ? 0 : fy > maxSy ? maxSy : fy;
    const y0 = Math.floor(cy);
    const y1 = y0 < maxSy ? y0 + 1 : maxSy;
    const wy = cy - y0;
    const wy0 = 1 - wy;
    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = y * dstW;

    for (let x = 0; x < dstW; x++) {
      const fx = (x + 0.5) * scaleX - 0.5;
      const cx = fx < 0 ? 0 : fx > maxSx ? maxSx : fx;
      const x0 = Math.floor(cx);
      const x1 = x0 < maxSx ? x0 + 1 : maxSx;
      const wx = cx - x0;

      const top = src[row0 + x0] * (1 - wx) + src[row0 + x1] * wx;
      const bot = src[row1 + x0] * (1 - wx) + src[row1 + x1] * wx;
      dst[dstRow + x] = top * wy0 + bot * wy;
    }
  }
  return dst;
}

export function boxFilter(src, width, height, radius, temp, out) {
  const r = Math.max(1, radius | 0);
  const size = width * height;
  const tmp = temp && temp.length === size ? temp : new Float32Array(size);
  const dst = out && out.length === size ? out : new Float32Array(size);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    let count = 0;
    const initEnd = Math.min(width - 1, r);
    for (let x = 0; x <= initEnd; x++) {
      sum += src[row + x];
      count++;
    }
    for (let x = 0; x < width; x++) {
      tmp[row + x] = sum / count;
      const removeIdx = x - r;
      const addIdx = x + r + 1;
      if (removeIdx >= 0) {
        sum -= src[row + removeIdx];
        count--;
      }
      if (addIdx < width) {
        sum += src[row + addIdx];
        count++;
      }
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sum = 0;
    let count = 0;
    const initEnd = Math.min(height - 1, r);
    for (let y = 0; y <= initEnd; y++) {
      sum += tmp[y * width + x];
      count++;
    }
    for (let y = 0; y < height; y++) {
      dst[y * width + x] = sum / count;
      const removeY = y - r;
      const addY = y + r + 1;
      if (removeY >= 0) {
        sum -= tmp[removeY * width + x];
        count--;
      }
      if (addY < height) {
        sum += tmp[addY * width + x];
        count++;
      }
    }
  }

  return dst;
}

export function guidedFilter(guide, mask, width, height, radius, eps) {
  const n = width * height;
  const r = Math.max(1, radius | 0);
  const tmp = new Float32Array(n);

  const meanI = boxFilter(guide, width, height, r, tmp);
  const meanP = boxFilter(mask, width, height, r, tmp);

  const prod = new Float32Array(n);
  for (let i = 0; i < n; i++) prod[i] = guide[i] * mask[i];
  const corrIP = boxFilter(prod, width, height, r, tmp);

  for (let i = 0; i < n; i++) prod[i] = guide[i] * guide[i];
  const corrII = boxFilter(prod, width, height, r, tmp);

  // Reuse buffers in-place to minimize peak memory on mobile devices
  const a = corrIP;
  const b = corrII;
  for (let i = 0; i < n; i++) {
    const mi = meanI[i];
    const mp = meanP[i];
    const varI = Math.max(0, corrII[i] - mi * mi);
    const covIP = corrIP[i] - mi * mp;
    const ai = covIP / (varI + eps);
    a[i] = ai;
    b[i] = mp - ai * mi;
  }

  const meanA = boxFilter(a, width, height, r, tmp, meanI);
  const meanB = boxFilter(b, width, height, r, tmp, meanP);

  const out = prod;
  for (let i = 0; i < n; i++) {
    out[i] = clamp(meanA[i] * guide[i] + meanB[i], 0, 1);
  }
  return out;
}

export function filterConnectedComponents(mask, width, height, opts = {}) {
  const n = width * height;
  const fgThreshold = opts.fgThreshold ?? 0.42;
  const minIslandRatio = opts.minIslandRatio ?? 0.0025;
  const minIslandPixels = opts.minIslandPixels ?? 24;
  const maxHoleRatio = opts.maxHoleRatio ?? 0.002;

  const out = new Float32Array(mask);
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  const compSizes = [0]; // 1-indexed
  let labelId = 0;
  let maxFgSize = 0;

  // Step 1: label foreground components (mask >= fgThreshold)
  for (let i = 0; i < n; i++) {
    if (out[i] < fgThreshold || labels[i] !== 0) continue;
    labelId++;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    labels[i] = labelId;

    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      if (x > 0) {
        const left = p - 1;
        if (labels[left] === 0 && out[left] >= fgThreshold) {
          labels[left] = labelId;
          queue[tail++] = left;
        }
      }
      if (x + 1 < width) {
        const right = p + 1;
        if (labels[right] === 0 && out[right] >= fgThreshold) {
          labels[right] = labelId;
          queue[tail++] = right;
        }
      }
      if (p >= width) {
        const up = p - width;
        if (labels[up] === 0 && out[up] >= fgThreshold) {
          labels[up] = labelId;
          queue[tail++] = up;
        }
      }
      if (p + width < n) {
        const down = p + width;
        if (labels[down] === 0 && out[down] >= fgThreshold) {
          labels[down] = labelId;
          queue[tail++] = down;
        }
      }
    }

    compSizes.push(tail);
    if (tail > maxFgSize) maxFgSize = tail;
  }

  // Zero out tiny isolated foreground speckles
  if (maxFgSize > 0) {
    const minKeep = Math.max(minIslandPixels, Math.round(maxFgSize * minIslandRatio));
    for (let i = 0; i < n; i++) {
      const lbl = labels[i];
      if (lbl > 0 && compSizes[lbl] < minKeep) {
        out[i] = 0;
      } else if (lbl === 0 && out[i] > 0 && out[i] < 0.14) {
        // Check if this faint halo is completely detached from any kept region
        const x = i % width;
        let nearKept = false;
        if (x > 0 && labels[i - 1] > 0 && compSizes[labels[i - 1]] >= minKeep) nearKept = true;
        else if (x + 1 < width && labels[i + 1] > 0 && compSizes[labels[i + 1]] >= minKeep) nearKept = true;
        else if (i >= width && labels[i - width] > 0 && compSizes[labels[i - width]] >= minKeep) nearKept = true;
        else if (i + width < n && labels[i + width] > 0 && compSizes[labels[i + width]] >= minKeep) nearKept = true;
        if (!nearKept) {
          out[i] = 0;
        }
      }
    }
  }

  // Step 2: fill tiny interior holes (background components NOT touching image border)
  if (maxFgSize > 0 && maxHoleRatio > 0) {
    const maxHoleArea = Math.max(8, Math.round(maxFgSize * maxHoleRatio));
    const bgVisited = new Uint8Array(n);

    for (let i = 0; i < n; i++) {
      if (out[i] >= fgThreshold || bgVisited[i]) continue;
      let head = 0;
      let tail = 0;
      let touchesBorder = false;
      queue[tail++] = i;
      bgVisited[i] = 1;

      while (head < tail) {
        const p = queue[head++];
        const x = p % width;
        const y = (p - x) / width;
        if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
          touchesBorder = true;
        }
        if (x > 0) {
          const left = p - 1;
          if (!bgVisited[left] && out[left] < fgThreshold) {
            bgVisited[left] = 1;
            queue[tail++] = left;
          }
        }
        if (x + 1 < width) {
          const right = p + 1;
          if (!bgVisited[right] && out[right] < fgThreshold) {
            bgVisited[right] = 1;
            queue[tail++] = right;
          }
        }
        if (p >= width) {
          const up = p - width;
          if (!bgVisited[up] && out[up] < fgThreshold) {
            bgVisited[up] = 1;
            queue[tail++] = up;
          }
        }
        if (p + width < n) {
          const down = p + width;
          if (!bgVisited[down] && out[down] < fgThreshold) {
            bgVisited[down] = 1;
            queue[tail++] = down;
          }
        }
      }

      if (!touchesBorder && tail <= maxHoleArea) {
        // Fill directly from queue without allocating an extra JS array of pixel indices
        for (let k = 0; k < tail; k++) {
          const p = queue[k];
          if (out[p] < 0.96) out[p] = 0.96;
        }
      }
    }
  }

  return out;
}

export function morphClose3x3(mask, width, height) {
  const n = width * height;
  const dilated = new Float32Array(n);
  const out = new Float32Array(n);

  for (let y = 0; y < height; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y + 1 < height ? y + 1 : height - 1;
    for (let x = 0; x < width; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < width ? x + 1 : width - 1;
      let maxV = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * width;
        for (let xx = x0; xx <= x1; xx++) {
          const v = mask[row + xx];
          if (v > maxV) maxV = v;
        }
      }
      dilated[y * width + x] = maxV;
    }
  }

  for (let y = 0; y < height; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y + 1 < height ? y + 1 : height - 1;
    for (let x = 0; x < width; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < width ? x + 1 : width - 1;
      let minV = 1;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * width;
        for (let xx = x0; xx <= x1; xx++) {
          const v = dilated[row + xx];
          if (v < minV) minV = v;
        }
      }
      // Subtle blend so we never thicken edges artificially
      const idx = y * width + x;
      out[idx] = Math.max(mask[idx], minV * 0.98);
    }
  }

  return out;
}

/**
 * Apply soft smoothstep contrast remapping to clear background haze while preserving
 * natural anti-aliased hair and fabric edges.
 * @param {Float32Array} mask
 * @param {number} low - values below become 0
 * @param {number} high - values above become 1
 * @returns {Float32Array}
 */
export function applySmoothstepRemap(mask, low, high) {
  const out = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    out[i] = smoothstep(low, high, mask[i]);
  }
  return out;
}

export function decontaminateEdges(rgba, alpha, width, height, opts = {}) {
  const n = width * height;
  const out = new Uint8ClampedArray(rgba);
  const strength = opts.strength ?? 0.88;
  const passes = Math.max(1, Math.min(8, opts.passes ?? 4));

  // Track known reliable foreground pixels using Uint8Array (4x less RAM than Float32Array)
  const known = new Uint8Array(n);
  const fr = new Uint8Array(n);
  const fg = new Uint8Array(n);
  const fb = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const a = alpha[i];
    if (a >= 0.90) {
      const p4 = i * 4;
      known[i] = 1;
      fr[i] = rgba[p4];
      fg[i] = rgba[p4 + 1];
      fb[i] = rgba[p4 + 2];
    }
  }

  // Multi-pass fast neighborhood propagation of pure foreground color outward across edge band
  const nextKnown = new Uint8Array(n);
  const nextR = new Uint8Array(n);
  const nextG = new Uint8Array(n);
  const nextB = new Uint8Array(n);

  for (let pass = 0; pass < passes; pass++) {
    let updated = 0;
    for (let y = 0; y < height; y++) {
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y + 1 < height ? y + 1 : height - 1;
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (known[i] || alpha[i] <= 0.015 || alpha[i] >= 0.97) {
          nextKnown[i] = 0;
          continue;
        }
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let weightSum = 0;
        for (let yy = y0; yy <= y1; yy++) {
          const row = yy * width;
          for (let xx = x0Clamp(x - 1, 0); xx <= x0ClampMax(x + 1, width - 1); xx++) {
            const ni = row + xx;
            if (!known[ni]) continue;
            const w = alpha[ni] * alpha[ni];
            sumR += fr[ni] * w;
            sumG += fg[ni] * w;
            sumB += fb[ni] * w;
            weightSum += w;
          }
        }
        if (weightSum > 0) {
          nextKnown[i] = 1;
          nextR[i] = Math.round(sumR / weightSum);
          nextG[i] = Math.round(sumG / weightSum);
          nextB[i] = Math.round(sumB / weightSum);
          updated++;
        } else {
          nextKnown[i] = 0;
        }
      }
    }
    if (updated === 0) break;
    for (let i = 0; i < n; i++) {
      if (nextKnown[i]) {
        known[i] = 1;
        fr[i] = nextR[i];
        fg[i] = nextG[i];
        fb[i] = nextB[i];
      }
    }
  }

  // Blend original pixel with estimated foreground color based on transparency
  for (let i = 0; i < n; i++) {
    const a = alpha[i];
    if (a <= 0.015 || a >= 0.97 || !known[i]) continue;
    const p4 = i * 4;
    // Stronger decontamination where pixel is more transparent (contains more old bg)
    const mix = clamp((1 - a) * strength, 0, 0.92);
    out[p4] = Math.round(clamp(rgba[p4] * (1 - mix) + fr[i] * mix, 0, 255));
    out[p4 + 1] = Math.round(clamp(rgba[p4 + 1] * (1 - mix) + fg[i] * mix, 0, 255));
    out[p4 + 2] = Math.round(clamp(rgba[p4 + 2] * (1 - mix) + fb[i] * mix, 0, 255));
  }

  return out;
}

function x0Clamp(v, min) {
  return v < min ? min : v;
}
function x0ClampMax(v, max) {
  return v > max ? max : v;
}

export function refineAndCompositeMask(srcRgba, imgW, imgH, rawMask, maskW, maskH, options = {}) {
  const n = imgW * imgH;
  const refinement = clamp(Number(options.edgeRefinement ?? 50), 0, 100) / 100;
  const useGuided = options.guidedFilterEnabled !== false;
  const useSpeckles = options.removeSpeckles !== false;
  const useDefringe = options.defringe !== false;

  // 1. High-quality bilinear upscale from model resolution back to photo resolution
  let alpha = resizeMaskBilinear(rawMask, maskW, maskH, imgW, imgH);

  // 2. Build grayscale guidance image [0, 1] from original RGB luminance
  const guide = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p4 = i * 4;
    guide[i] = (0.299 * srcRgba[p4] + 0.587 * srcRgba[p4 + 1] + 0.114 * srcRgba[p4 + 2]) / 255;
  }

  // 3. Remove tiny floating speckle islands & fill micro interior holes BEFORE edge filter
  if (useSpeckles) {
    alpha = filterConnectedComponents(alpha, imgW, imgH, {
      fgThreshold: 0.40,
      minIslandRatio: 0.002 + refinement * 0.003,
      minIslandPixels: 24,
      maxHoleRatio: 0.0025,
    });
  }

  // 4. Thin morphological closing on moderate-size images to seal 1px dark shirt/hair pinholes
  if (useSpeckles && Math.max(imgW, imgH) <= 2000) {
    alpha = morphClose3x3(alpha, imgW, imgH);
  }

  // 5. Guided Filter (snaps mask edges cleanly onto real hair/face/shoulder contours)
  if (useGuided) {
    const baseRadius = clamp(Math.round(Math.max(imgW, imgH) / 280), 3, 7);
    const eps = 0.004 + (1 - refinement) * 0.008;
    alpha = guidedFilter(guide, alpha, imgW, imgH, baseRadius, eps);
  }

  // 6. Soft smoothstep contrast remap (removes faint haze, preserves smooth anti-aliased edge)
  const low = 0.08 + refinement * 0.16;  // 0.08..0.24
  const high = 0.94 - refinement * 0.14; // 0.94..0.80
  alpha = applySmoothstepRemap(alpha, low, Math.max(low + 0.18, high));

  // Final speckle pass strictly for faint detached wisps created by filtering
  if (useSpeckles) {
    alpha = filterConnectedComponents(alpha, imgW, imgH, {
      fgThreshold: 0.35,
      minIslandRatio: 0.0018,
      minIslandPixels: 18,
      maxHoleRatio: 0.0012,
    });
  }

  // 7. Color decontamination / defringing on semi-transparent boundary pixels
  const cleanRgb = useDefringe
    ? decontaminateEdges(srcRgba, alpha, imgW, imgH, { passes: 5, strength: 0.9 })
    : srcRgba;

  // 8. Final RGBA compositing (transparent PNG or solid replacement background)
  const solid = options.bgColor && options.bgColor !== 'transparent'
    ? parseHexColor(options.bgColor)
    : null;

  const out = new Uint8ClampedArray(n * 4);
  let kept = 0;
  let semi = 0;

  for (let i = 0; i < n; i++) {
    const a = clamp(alpha[i], 0, 1);
    const p4 = i * 4;
    if (a > 0.5) kept++;
    else if (a > 0.05) semi++;

    if (solid) {
      const inv = 1 - a;
      out[p4] = Math.round(cleanRgb[p4] * a + solid[0] * inv);
      out[p4 + 1] = Math.round(cleanRgb[p4 + 1] * a + solid[1] * inv);
      out[p4 + 2] = Math.round(cleanRgb[p4 + 2] * a + solid[2] * inv);
      out[p4 + 3] = 255;
    } else {
      out[p4] = a > 0.004 ? cleanRgb[p4] : 0;
      out[p4 + 1] = a > 0.004 ? cleanRgb[p4 + 1] : 0;
      out[p4 + 2] = a > 0.004 ? cleanRgb[p4 + 2] : 0;
      out[p4 + 3] = Math.round(a * 255);
    }
  }

  return {
    rgba: out,
    alpha,
    stats: {
      keptFraction: kept / n,
      semiFraction: semi / n,
    },
  };
}
