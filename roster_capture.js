/*
 * 캡처로 로스터 갱신: 게임 '팀 편성' 화면 캡처에서 버디 카드를 찾아
 * 캐릭터(아이콘 대조)와 기술 레벨(왼쪽 아래 숫자)을 읽습니다.
 * 모든 계산은 브라우저 안에서만 하며 캡처는 어디에도 전송하지 않습니다.
 */
(function () {
    'use strict';
    const FINE = 64;      // 정밀 비교 크기
    const COARSE = 16;    // 1차 거르기 크기
    const POKE = 12;      // 포켓몬 원 비교 크기
    const MIN_WHOLE = 0.45;   // 전체 그림 점수가 이보다 낮으면 카드가 아니거나 잘린 카드로 봄
    const MIN_POKE = 0.35;    // 포켓몬 원 점수 하한
    const MIN_SCORE = 1.0;    // 전체+포켓몬 합산 점수 하한(흐리게 표시된 카드 등 엉뚱한 인식 방지)
    const DIGIT_HEIGHT = 26;  // 레벨 숫자 전체 높이(72 기준 칸에서)
    const CLOSE_MARGIN = 0.1; // 1·2순위 합산 점수 차가 이보다 작으면 뱃지 영역으로 다시 비교
    const HERO_POKE = 0.7, HERO_FACE = 0.5, HERO_WHOLE = 0.62; // 주인공 판정: 포켓몬 원 점수 하한, 1순위를 미덥지 않게 보는 얼굴·전체 점수

    // 숫자 견본(가로 20 x 세로 28, '#'=글자). 게임 캡처에서 뽑은 것. 2는 견본이 생기면 추가.
    const DIGIT_TEMPLATES = {
        1: [
            ['....................', '...#############....', '..##############....', '.###############....', '.#######....#####...', '.#####......#####...', '#####.......#####...', '#####.......#####...', '#######.....#####...', '.#######....#####...', '.########...#####...', '..#######...####....', '...######...####....', '....#####...####....', '....#####...####....', '.....####...####....', '....#####...#####...', '....#####...#####...', '...######...######..', '.########...#######.', '#########...########', '#########...########', '########.....#######', '#####..........#####', '#####...........####', '#####...........####', '####################', '####################'],
            ['....................', '......##########....', '...##############...', '.################...', '##################..', '########....######..', '######.......#####..', '####.........#####..', '####.........#####..', '#####........#####..', '#######......#####..', '#######......#####..', '########.....#####..', '.#######.....#####..', '..######.....#####..', '...#####.....#####..', '...#####.....#####..', '...#####.....#####..', '...#####.....#####..', '..######.....#####..', '.#######.....######.', '########.....#######', '########.....#######', '#######......#######', '####............####', '####.............###', '###..............###', '###..............###'],
            ['....................', '....############....', '..###############...', '.################...', '##################..', '#######......#####..', '#####........#####..', '####.........#####..', '####.........#####..', '######.......#####..', '#######......#####..', '########.....#####..', '.#######.....#####..', '..######.....#####..', '..######.....#####..', '...#####.....#####..', '...#####.....#####..', '....####.....#####..', '....####.....#####..', '...#####.....#####..', '..######.....######.', '.#######.....#######', '########.....#######', '########.....#######', '#######.......######', '####.............###', '####.............###', '####.............###']
        ],
        2: [
            ['....................', '.....#########......', '...#############....', '.################...', '##################..', '##########.########.', '######........#####.', '#####..........#####', '####............####', '####...####.....####', '############....####', '############.....###', '############.....###', '.###########.....###', '..##########....####', '.....######.....####', '.....######.....####', '.....#####.....#####', '...#######....#####.', '...######.....######', '..######.....#######', '.######.....########', '######......########', '#####.......########', '####............####', '####.............###', '####..............##', '####..............##'],
            ['....................', '..#############.....', '.################...', '##################..', '#######.....######..', '#####.........#####.', '####..........#####.', '####...........####.', '#####.#####....#####', '###########.....####', '###########.....####', '.##########.....####', '..#########....#####', '....#######....####.', '.....######....####.', '.....######...#####.', '....######....#####.', '...######....######.', '..######....#######.', '.#######....########', '#######....#########', '######.....#########', '#####......#########', '####............####', '####.............###', '####............####', '####################', '####################']
        ],
        3: [
            ['....................', '..#############.....', '#################...', '##################..', '###################.', '######......########', '###...........######', '###...........######', '##..............####', '#................###', '###..######......###', '###..######.......##', '############......##', '############......##', '###########......###', '#########........###', '#######..........###', '#######.........####', '######..........####', '######..........####', '#######..........###', '#######...........##', '###########.......##', '############......##', '#############.....##', '#############.....##', '#############.....##', '#############.....##'],
            ['....................', '....############....', '...##############...', '.#################..', '###################.', '#######.......#####.', '#####..........#####', '#####...........####', '#####....##.....####', '###########......###', '############.....###', '.###########.....###', '..#########.....####', '...########.....####', '...######.......####', '...#####........####', '...######.......####', '..##########.....###', '.############.....##', '#############.....##', '#############.....##', '#####.######......##', '####.............###', '####............####', '#####..........#####', '#######.......######', '####################', '####################'],
            ['....................', '.....##########.....', '...#############....', '..###############...', '.#################..', '#######......######.', '######........######', '#####...###....#####', '############....####', '.###########....####', '.###########....####', '..##########....####', '...#######.....#####', '....####......######', '....####......######', '...######.......####', '..##########....####', '.############....###', '#############....###', '#############....###', '#####.#######....###', '####............####', '#####..........#####', '#######......######.', '###################.', '.##################.', '.################...', '...############.....'],
            ['....................', '.....#########......', '...#############....', '.#################..', '###################.', '########....########', '#####.........######', '####...........#####', '####............####', '####...####.....####', '############.....###', '############.....###', '.###########.....###', '..#########.....####', '..######........####', '...####.........####', '...####.........####', '..######........####', '..#########......###', '.###########.....###', '#############.....##', '#############.....##', '#############.....##', '####...#####.....###', '###..............###', '####............####', '####............####', '####............####'],
            ['....................', '.....#########......', '...##############...', '.#################..', '###################.', '#######.....########', '#####.........######', '####............####', '####............####', '####...####.....####', '############.....###', '############.....###', '.###########.....###', '..#########.....####', '..######........####', '...####.........####', '...####.........####', '..######........####', '..#########......###', '.############....###', '#############.....##', '#############.....##', '#############.....##', '####...#####.....###', '###..............###', '####............####', '#####..........#####', '#####..........#####']
        ],
        4: [
            ['....................', '........###########.', '.......############.', '......##############', '.....###############', '.....######....#####', '....######......####', '....#####.......####', '...#####........####', '..######........####', '..#####.........####', '.######.........####', '.#####..........####', '######...###....####', '#####....###....####', '####....####....####', '####....####....####', '###.....####.....###', '###......##......###', '###...............##', '###...............##', '###...............##', '###########......###', '############....####', '############....####', '############....####', '.......#####....####', '.......#####....####'],
            ['....................', '.......###########..', '......#############.', '.....###############', '....################', '....#######....#####', '...######.......####', '...#####........####', '..#####.........####', '.######.........####', '.#####..........####', '######..........####', '#####...........####', '#####...####....####', '####....####....####', '###....#####....####', '###....#####....####', '##.....#####....####', '##......###......###', '#.................##', '##................##', '##................##', '###########......###', '############....####', '############....####', '############....####', '......######....####', '......######....####']
        ],
        5: [
            ['....................', '....###.......######', '####################', '####################', '####################', '####################', '#####..............#', '#####..............#', '#####..............#', '###................#', '###.......##########', '###.....############', '###.....############', '###.....############', '###.....############', '###.....############', '###............#####', '#####............###', '#####.............##', '#####..#####.......#', '#####..#####.......#', '#############......#', '#############......#', '##############.....#', '##############.....#', '##############.....#', '#############......#', '#############......#'],
            ['....................', '...#################', '.###################', '.###################', '.###################', '.#####...........###', '.####............###', '.####............###', '.####......#########', '.####....###########', '.####....###########', '.####....###########', '.####....###########', '.####.........######', '.####..........#####', '.####...........####', '.#####...........###', '.###########.....###', '.############.....##', '.############.....##', '#############.....##', '#############.....##', '#############....###', '####...#####.....###', '####............####', '####...........#####', '#####.........######', '#####.........######'],
            ['....................', '...#################', '.###################', '.###################', '.###################', '.#####...........###', '.####............###', '.####............###', '.####......#########', '.####....###########', '.####....###########', '.####....###########', '.####....###########', '.####.........######', '.####..........#####', '.####...........####', '.#####...........###', '.###########.....###', '.############.....##', '.############.....##', '#############.....##', '#############.....##', '#############....###', '####...#####.....###', '####............####', '####...........#####', '#####.........######', '#####.........######'],
            ['....................', '..##################', '.###################', '.###################', '.#####.........#####', '.#####..........####', '.#####..........####', '.#####....##########', '.#####..############', '.#####..############', '.#####..###########.', '.#####........#####.', '.#####........######', '.#####.........#####', '.#####..##......####', '.###########....####', '.###########....####', '.###########....####', '############....####', '############....####', '####...####....#####', '####...........#####', '#####.........#####.', '######........#####.', '##################..', '.################...', '..##############....', '....###########.....']
        ]
    };

    function makeCanvas(w, h) {
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        return c;
    }

    // 카드 한 변을 0~1로 봤을 때: Lv 표시(오른쪽 위), 레벨 숫자(왼쪽 아래), 맨 윗줄은 비교에서 뺌
    function staticMask(n) {
        const m = new Uint8Array(n * n);
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
            const fy = y / n, fx = x / n;
            m[y * n + x] = (fy < 0.22 && fx > 0.42) || (fy > 0.68 && fx < 0.30) || fy < 0.10 ? 0 : 1;
        }
        return m;
    }
    // 같은 트레이너·포켓몬 조합(아르코스/마스터 등)을 가르는 자리: 역할 아이콘, 메달, 오른쪽 둘째 타입 원
    function badgeMask(n) {
        const m = new Uint8Array(n * n);
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
            const fy = y / n, fx = x / n;
            m[y * n + x] = (fx < 0.26 && fy > 0.28 && fy < 0.46) || (fx < 0.22 && fy > 0.48 && fy < 0.66) || (fx > 0.76 && fy > 0.38 && fy < 0.56) ? 1 : 0;
        }
        return m;
    }
    function boxMask(n, x0, x1, y0, y1) {
        const m = new Uint8Array(n * n);
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) m[y * n + x] = x / n >= x0 && x / n < x1 && y / n >= y0 && y / n < y1 ? 1 : 0;
        return m;
    }
    const MASK_POKE = boxMask(FINE, 0.56, 1, 0.52, 1);      // 오른쪽 아래 포켓몬 원
    const MASK_FACE = boxMask(FINE, 0.24, 0.76, 0.22, 0.72); // 가운데 얼굴
    const MASK_FINE = staticMask(FINE);
    const MASK_BADGE = badgeMask(FINE);
    const MASK_COARSE = staticMask(COARSE);

    // 64px RGBA -> 16px RGB 평균
    function toCoarse(rgba) {
        const k = FINE / COARSE, out = new Float32Array(COARSE * COARSE * 3);
        for (let y = 0; y < COARSE; y++) for (let x = 0; x < COARSE; x++) {
            let r = 0, g = 0, b = 0;
            for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) {
                const i = ((y * k + dy) * FINE + x * k + dx) * 4;
                r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2];
            }
            const o = (y * COARSE + x) * 3, d = k * k;
            out[o] = r / d; out[o + 1] = g / d; out[o + 2] = b / d;
        }
        return out;
    }

    // 마스크 안 RGB 값의 정규화 상관. a: 아이콘(rgba, 알파 포함), b: 카드 조각(rgba)
    function nccFine(a, b, mask) {
        let n = 0, sa = 0, sb = 0;
        for (let p = 0; p < FINE * FINE; p++) {
            if (!mask[p] || a[p * 4 + 3] <= 200) continue;
            const i = p * 4;
            sa += a[i] + a[i + 1] + a[i + 2]; sb += b[i] + b[i + 1] + b[i + 2]; n += 3;
        }
        if (n < 60) return 0;
        const ma = sa / n, mb = sb / n;
        let ab = 0, aa = 0, bb = 0;
        for (let p = 0; p < FINE * FINE; p++) {
            if (!mask[p] || a[p * 4 + 3] <= 200) continue;
            const i = p * 4;
            for (let c = 0; c < 3; c++) { const x = a[i + c] - ma, y = b[i + c] - mb; ab += x * y; aa += x * x; bb += y * y; }
        }
        return ab / Math.sqrt(aa * bb + 1e-6);
    }

    const RosterCapture = {
        icons: null, // [{ code, fine: Uint8ClampedArray, cmask: Uint8Array, cvals: Float32Array, cnorm, ccount }]

        // 아이콘 준비: codes 목록의 그림을 한 번씩 읽어 특징을 만들어 둠
        // 주인공 버디 코드 목록(생김새가 유저마다 다름)
        setHeroCodes(codes) { this.heroCodes = new Set(codes || []); },

        async prepare(codes, iconSrc, onProgress) {
            const have = new Map((this.icons || []).map(icon => [icon.code, icon]));
            const canvas = makeCanvas(FINE, FINE);
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx.imageSmoothingQuality = 'high';
            const list = [];
            let done = 0;
            const loadOne = async code => {
                if (have.has(code)) { list.push(have.get(code)); return; }
                const sources = [].concat(iconSrc(code));
                for (const src of sources) {
                    try {
                        const img = await new Promise((resolve, reject) => { const im = new Image(); im.onload = () => resolve(im); im.onerror = reject; im.src = src; });
                        ctx.clearRect(0, 0, FINE, FINE);
                        ctx.drawImage(img, 0, 0, FINE, FINE);
                        const fine = ctx.getImageData(0, 0, FINE, FINE).data;
                        list.push(this.makeIcon(code, fine));
                        return;
                    } catch (_) { /* 다음 주소 시도 */ }
                }
            };
            const queue = codes.slice();
            const worker = async () => { while (queue.length) { await loadOne(queue.shift()); done += 1; if (onProgress && done % 20 === 0) onProgress(done, codes.length); } };
            await Promise.all(Array.from({ length: 8 }, worker));
            list.sort((p, q) => (p.code < q.code ? -1 : 1));
            this.icons = list;
            return list.length;
        },

        makeIcon(code, fine) {
            const coarse = toCoarse(fine);
            const k = FINE / COARSE;
            const cmask = new Uint8Array(COARSE * COARSE);
            for (let y = 0; y < COARSE; y++) for (let x = 0; x < COARSE; x++) {
                // 그 칸의 가운데 알파로 판단
                const alpha = fine[((y * k + (k >> 1)) * FINE + x * k + (k >> 1)) * 4 + 3];
                cmask[y * COARSE + x] = MASK_COARSE[y * COARSE + x] && alpha > 200 ? 1 : 0;
            }
            let n = 0, sum = 0;
            for (let p = 0; p < cmask.length; p++) if (cmask[p]) { sum += coarse[p * 3] + coarse[p * 3 + 1] + coarse[p * 3 + 2]; n += 3; }
            const mean = n ? sum / n : 0;
            const cvals = new Float32Array(coarse.length);
            let norm = 0;
            for (let p = 0; p < cmask.length; p++) if (cmask[p]) for (let c = 0; c < 3; c++) { const v = coarse[p * 3 + c] - mean; cvals[p * 3 + c] = v; norm += v * v; }
            return { code, fine, cmask, cvals, cnorm: Math.sqrt(norm) + 1e-6, ccount: n, poke: this.pokeFeature(fine, FINE, 0.58, 0.54, 0.40) };
        },

        // 정사각 영역(왼쪽 위 fx,fy, 한 변 fs: 0~1)을 12x12로 줄여 평균을 뺀 단위 벡터로. 투명한 곳은 회색 취급
        pokeFeature(rgba, n, fx, fy, fs) {
            const out = new Float32Array(POKE * POKE * 3);
            const x0 = fx * n, y0 = fy * n, cell = fs * n / POKE;
            let sum = 0;
            for (let py = 0; py < POKE; py++) for (let px = 0; px < POKE; px++) {
                let r = 0, g = 0, b = 0, cnt = 0;
                const ya = Math.floor(y0 + py * cell), yb = Math.max(ya + 1, Math.floor(y0 + (py + 1) * cell));
                const xa = Math.floor(x0 + px * cell), xb = Math.max(xa + 1, Math.floor(x0 + (px + 1) * cell));
                for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
                    if (x < 0 || y < 0 || x >= n || y >= n) { r += 128; g += 128; b += 128; cnt++; continue; }
                    const i = (y * n + x) * 4, al = rgba[i + 3] / 255;
                    r += rgba[i] * al + 128 * (1 - al); g += rgba[i + 1] * al + 128 * (1 - al); b += rgba[i + 2] * al + 128 * (1 - al); cnt++;
                }
                const o = (py * POKE + px) * 3;
                out[o] = r / cnt; out[o + 1] = g / cnt; out[o + 2] = b / cnt;
                sum += out[o] + out[o + 1] + out[o + 2];
            }
            const mean = sum / out.length;
            let norm = 0;
            for (let i = 0; i < out.length; i++) { out[i] -= mean; norm += out[i] * out[i]; }
            norm = Math.sqrt(norm) + 1e-6;
            for (let i = 0; i < out.length; i++) out[i] /= norm;
            return out;
        },

        coarseScores(cropCoarse) {
            const icons = this.icons, out = new Float32Array(icons.length);
            for (let k = 0; k < icons.length; k++) {
                const icon = icons[k], m = icon.cmask, a = icon.cvals;
                let ab = 0, sb = 0, sbb = 0;
                for (let p = 0; p < m.length; p++) {
                    if (!m[p]) continue;
                    const i = p * 3, b0 = cropCoarse[i], b1 = cropCoarse[i + 1], b2 = cropCoarse[i + 2];
                    ab += a[i] * b0 + a[i + 1] * b1 + a[i + 2] * b2;
                    sb += b0 + b1 + b2; sbb += b0 * b0 + b1 * b1 + b2 * b2;
                }
                const varB = sbb - sb * sb / (icon.ccount || 1);
                out[k] = ab / (icon.cnorm * Math.sqrt(Math.max(varB, 1e-6)));
            }
            return out;
        },

        // 노란 별 줄로 카드 격자를 찾음. { u, size, rows:[y], cols:[x] } (카드 왼쪽 위 좌표)
        findGrid(image) {
            const W = image.width, H = image.height, d = image.data;
            const yellow = new Uint8Array(W * H);
            const rowCount = new Uint32Array(H);
            for (let y = 0; y < H; y++) {
                let n = 0;
                for (let x = 0; x < W; x++) {
                    const i = (y * W + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
                    if (r > 205 && g > 180 && b < 165 && r - b > 80 && g <= r + 8) { yellow[y * W + x] = 1; n++; }
                }
                rowCount[y] = n;
            }
            const runs = [];
            let start = -1;
            for (let y = 0; y <= H; y++) {
                const on = y < H && rowCount[y] > 0.025 * W;
                if (on && start < 0) start = y;
                if (!on && start >= 0) {
                    if (y - start > 0.005 * W) { let max = 0; for (let k = start; k < y; k++) max = Math.max(max, rowCount[k]); runs.push({ start, end: y, max }); }
                    start = -1;
                }
            }
            // 별 3개 x 4칸이 한 줄에 있는 줄 = 가장 진한 줄. 그 줄에서 열 위치와 배율을 구함
            const columnsAt = run => {
                const band = Math.round(0.02 * W), colCount = new Uint16Array(W);
                for (let y = run.start; y < Math.min(H, run.start + band); y++) for (let x = 0; x < W; x++) colCount[x] += yellow[y * W + x];
                const spans = [];
                let s = -1;
                for (let x = 0; x <= W; x++) {
                    const on = x < W && colCount[x] > 0;
                    if (on && s < 0) s = x;
                    if (!on && s >= 0) {
                        if (spans.length && s - spans[spans.length - 1].end < 0.012 * W) spans[spans.length - 1].end = x;
                        else spans.push({ start: s, end: x });
                        s = -1;
                    }
                }
                return spans.filter(span => { const w = (span.end - span.start) / W; return w > 0.055 && w < 0.095; });
            };
            let best = null;
            runs.forEach(run => {
                if (run.end - run.start > 0.035 * W) return;
                const cols = columnsAt(run);
                if (cols.length < 2) return;
                const gaps = [];
                for (let k = 1; k < cols.length; k++) gaps.push(cols[k].start - cols[k - 1].start);
                gaps.sort((p, q) => p - q);
                const pitch = gaps[0];
                // 간격이 고른 줄만 인정
                if (!gaps.every(g => Math.abs(g / pitch - Math.round(g / pitch)) < 0.06)) return;
                if (pitch / W < 0.17 || pitch / W > 0.3) return;
                if (!best || cols.length > best.cols.length || (cols.length === best.cols.length && run.max > best.run.max)) best = { run, cols, pitch };
            });
            if (!best) return this.findFramedGrid(yellow, runs, W, H);
            const u = best.pitch / 260.3;
            const size = 219 * u;
            const firstX = best.cols[0].start - 2 * u;
            // 왼쪽으로 더 있는 열까지 포함해 4열로 맞춤
            let x0 = firstX;
            while (x0 - best.pitch > 0.03 * W) x0 -= best.pitch;
            const cols = [];
            for (let x = x0; x + size < W; x += best.pitch) cols.push(x);
            // 가장 진한 줄에서 위아래로 한 줄씩 이어지는 동안만 인정(위쪽 편성 칸 같은 다른 영역 제외)
            const rowAt = k => { const predicted = best.run.start + k * best.pitch; return runs.find(run => Math.abs(run.start - predicted) < 0.012 * W); };
            const rows = [best.run.start - 4 * u];
            for (let k = -1; k >= -12; k--) { const hit = rowAt(k); if (!hit) break; rows.unshift(hit.start - 4 * u); }
            for (let k = 1; k <= 12; k++) { const hit = rowAt(k); if (!hit) break; rows.push(hit.start - 4 * u); }
            return { u, size, rows: this.extendRows(rows, best.pitch, cols.slice(0, 4), u, yellow, runs, W, H), cols: cols.slice(0, 4) };
        },

        // 테두리 있는 줄과 없는 줄이 섞인 목록(강화 화면): 찾은 줄에서 같은 간격으로 위아래를 더 살펴 별이 보이는 줄을 보탬
        extendRows(found, pitch, cols, u, yellow, runs, W, H) {
            const anchors = runs.map(run => { const h = (run.end - run.start) / W; return h < 0.035 ? run.start - 4 * u : (h > 0.15 && h < 0.2 ? run.start + 14 * u : -1); }).filter(v => v >= 0);
            const snap = y => { let best = y; anchors.forEach(v => { if (Math.abs(v - y) < 0.008 * W && (best === y || Math.abs(v - y) < Math.abs(best - y))) best = v; }); return best; };
            const hasStars = y0 => {
                const top = Math.round(y0 + 3 * u), bottom = Math.min(H, Math.round(top + 0.022 * W));
                if (top < 0) return false;
                let n = 0;
                cols.forEach(x0 => { const left = Math.max(0, Math.round(x0 + 2 * u)), right = Math.min(W, Math.round(left + 0.085 * W)); for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) n += yellow[y * W + x]; });
                return n > 0.0004 * W * W;
            };
            const rows = found.slice().sort((p, q) => p - q);
            for (let k = 0; k < 12; k++) { const y = snap(rows[0] - pitch * 1.001); if (y < 0 || !hasStars(y)) break; rows.unshift(y); }
            for (let k = 0; k < 12; k++) { const y = snap(rows[rows.length - 1] + pitch * 1.001); if (y + 0.8 * 219 * u > H || !hasStars(y)) break; rows.push(y); }
            return rows;
        },

        // 강화 화면처럼 카드마다 금색 테두리가 있는 목록: 별 줄 대신 금색 카드 덩어리로 격자를 찾음
        findFramedGrid(yellow, runs, W, H) {
            const tall = runs.filter(run => { const h = (run.end - run.start) / W; return h > 0.15 && h < 0.2; });
            if (!tall.length) return null;
            const band = Math.round(0.01 * W), first = tall[0], colCount = new Uint16Array(W);
            for (let y = first.start; y < Math.min(H, first.start + band); y++) for (let x = 0; x < W; x++) colCount[x] += yellow[y * W + x];
            const spans = [];
            let s = -1;
            for (let x = 0; x <= W; x++) {
                const on = x < W && colCount[x] > 0;
                if (on && s < 0) s = x;
                if (!on && s >= 0) {
                    if (spans.length && s - spans[spans.length - 1].end < 0.012 * W) spans[spans.length - 1].end = x;
                    else spans.push({ start: s, end: x });
                    s = -1;
                }
            }
            const cards = spans.filter(span => { const w = (span.end - span.start) / W; return w > 0.12 && w < 0.2; });
            if (cards.length < 2) return null;
            const gaps = [];
            for (let k = 1; k < cards.length; k++) gaps.push(cards[k].start - cards[k - 1].start);
            gaps.sort((p, q) => p - q);
            const rough = gaps[0];
            if (rough / W < 0.17 || rough / W > 0.3) return null;
            if (!gaps.every(g => Math.abs(g / rough - Math.round(g / rough)) < 0.06)) return null;
            // 처음과 마지막 카드 사이 거리로 간격을 다시 구함(한 칸 간격만 쓰면 오차가 쌓임)
            const span = cards[cards.length - 1].start - cards[0].start;
            const pitch = span / Math.round(span / rough);
            const u = pitch / 260.3, size = 219 * u;
            let x0 = cards[0].start - 12 * u;
            while (x0 - pitch > 0.03 * W) x0 -= pitch;
            const cols = [];
            for (let x = x0; x + size < W; x += pitch) cols.push(x);
            return { u, size, rows: this.extendRows(tall.map(run => run.start + 14 * u), pitch, cols.slice(0, 4), u, yellow, runs, W, H), cols: cols.slice(0, 4), framed: true };
        },

        // 카드 한 장 인식
        matchCard(source, x0, y0, size, work) {
            const ctx = work.getContext('2d', { willReadFrequently: true });
            ctx.imageSmoothingQuality = 'high';
            const grab = (dx, dy, scale) => {
                const s = size * scale, x = x0 + dx - (s - size) / 2, y = y0 + dy - (s - size) / 2;
                ctx.clearRect(0, 0, FINE, FINE);
                ctx.drawImage(source, x, y, s, s, 0, 0, FINE, FINE);
                return ctx.getImageData(0, 0, FINE, FINE).data;
            };
            const step = size / 55;
            // 1차: 작은 크기(포즈 차이에 둔감)로 전체 아이콘과 비교. 위치·크기를 조금씩 바꿔 가장 잘 맞는 값을 씀
            const count = this.icons.length;
            const whole = new Float32Array(count).fill(-1);
            for (const scale of [0.95, 1, 1.05]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const scores = this.coarseScores(toCoarse(grab(dx * step * 2.5, dy * step * 2.5, scale)));
                for (let k = 0; k < count; k++) if (scores[k] > whole[k]) whole[k] = scores[k];
            }
            // 포켓몬 원: 게임 카드에서는 아이콘보다 조금 크게 그려지므로 크기·위치를 따로 찾아 비교
            const P = 96;
            work.width = P; work.height = P;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(source, x0, y0, size, size, 0, 0, P, P);
            const big = ctx.getImageData(0, 0, P, P).data;
            work.width = FINE; work.height = FINE;
            ctx.imageSmoothingQuality = 'high';
            const poke = new Float32Array(count).fill(-1);
            for (const fs of [0.38, 0.42, 0.46, 0.5]) for (let oy = 0.46; oy <= 0.621; oy += 0.04) for (let ox = 0.52; ox <= 0.681; ox += 0.04) {
                const feature = this.pokeFeature(big, P, ox, oy, fs);
                for (let k = 0; k < count; k++) {
                    const a = this.icons[k].poke;
                    let dot = 0;
                    for (let i = 0; i < a.length; i++) dot += a[i] * feature[i];
                    if (dot > poke[k]) poke[k] = dot;
                }
            }
            const order = Array.from({ length: count }, (_, k) => k).sort((p, q) => (whole[q] + poke[q]) - (whole[p] + poke[p])).slice(0, 6);
            // 2차: 상위 후보만 큰 크기로 뱃지 영역을 따로 봄
            const results = order.map(k => ({ icon: this.icons[k], whole: whole[k], poke: poke[k], score: whole[k] + poke[k], fine: -1, badge: 0, face: -1 }));
            // 주인공은 유저마다 생김새가 달라서 포켓몬 원만으로 따로 찾아 둠
            let heroIndex = -1;
            if (this.heroCodes) for (let k = 0; k < count; k++) if (this.heroCodes.has(this.icons[k].code) && (heroIndex < 0 || poke[k] > poke[heroIndex])) heroIndex = k;
            let hero = heroIndex < 0 ? null : results.find(result => result.icon === this.icons[heroIndex]);
            if (heroIndex >= 0 && !hero) { hero = { icon: this.icons[heroIndex], whole: whole[heroIndex], poke: poke[heroIndex], score: whole[heroIndex] + poke[heroIndex], fine: -1, badge: 0, face: -1 }; results.push(hero); }

            for (const scale of [0.96, 1, 1.04]) for (let dy = -3; dy <= 3; dy++) for (let dx = -2; dx <= 2; dx++) {
                const crop = grab(dx * step, dy * step, scale);
                results.forEach(result => {
                    const fine = nccFine(result.icon.fine, crop, MASK_FINE);
                    if (fine > result.fine) { result.fine = fine; result.badge = nccFine(result.icon.fine, crop, MASK_BADGE); }
                    const face = nccFine(result.icon.fine, crop, MASK_FACE);
                    if (face > result.face) result.face = face;
                });
            }
            const top = results[0];
            // 1순위가 미덥지 않고(얼굴이 덜 닮음) 주인공 포켓몬이 잘 맞으면 주인공으로 봄
            const topWeak = top.whole < MIN_WHOLE || top.poke < MIN_POKE || top.face < HERO_FACE || top.whole < HERO_WHOLE;
            if (hero && topWeak && hero.poke >= HERO_POKE && hero.poke >= top.poke - 0.05) {
                const topValid = hero !== top && top.whole >= MIN_WHOLE && top.poke >= MIN_POKE && hero.poke - top.poke < 0.08;
                const list = topValid ? [hero, top] : [hero];
                return {
                    code: hero.icon.code, score: hero.score, whole: hero.whole, poke: hero.poke, face: hero.face, fine: hero.fine, ambiguous: topValid, unsure: false, hero: true,
                    candidates: list.map(result => ({ code: result.icon.code, score: Number(result.score.toFixed(2)), whole: Number(result.whole.toFixed(2)), poke: Number(result.poke.toFixed(2)), badge: Number(result.badge.toFixed(2)) }))
                };
            }
            if (top.whole < MIN_WHOLE || top.poke < MIN_POKE || top.score < MIN_SCORE) return null;
            // 점수가 붙어 있는 후보(같은 트레이너·포켓몬의 다른 버전)는 뱃지 영역 점수로 다시 정함
            const close = results.filter(result => top.score - result.score < CLOSE_MARGIN);
            let chosen = top, ambiguous = false;
            if (close.length > 1) {
                const byBadge = close.slice().sort((p, q) => q.badge - p.badge);
                if (byBadge[0] !== top && byBadge[0].badge - top.badge > 0.1) chosen = byBadge[0];
                // 뱃지 점수 차가 뚜렷하지 않으면 사람이 확인하도록 표시
                const rival = byBadge.find(result => result !== chosen);
                ambiguous = chosen.badge - rival.badge < 0.12;
            }
            return {
                code: chosen.icon.code, score: chosen.score, whole: chosen.whole, poke: chosen.poke, face: chosen.face, fine: chosen.fine, ambiguous,
                // 얼굴 부분이 덜 닮았으면(앱에 아이콘이 없는 캐릭터일 수 있음) 사람이 확인하도록 표시
                unsure: chosen.face < 0.4 || chosen.score < 1.1,
                candidates: (close.length > 1 ? close : results.slice(0, 3)).map(result => ({ code: result.icon.code, score: Number(result.score.toFixed(2)), whole: Number(result.whole.toFixed(2)), poke: Number(result.poke.toFixed(2)), badge: Number(result.badge.toFixed(2)) }))
            };
        },

        // 왼쪽 아래 레벨 표시: { digit(1~5 또는 0=못 읽음), swirl(소용돌이 여부), digitScore, bitmap }
        readLevel(source, x0, y0, u, work) {
            const S = 72;
            const ctx = work.getContext('2d', { willReadFrequently: true });
            work.width = S; work.height = S;
            ctx.drawImage(source, x0 - 6 * u, y0 + 150 * u, S * u, S * u, 0, 0, S, S);
            const d = ctx.getImageData(0, 0, S, S).data;
            work.width = FINE; work.height = FINE;
            const isInk = i => d[i] < 130 && d[i + 1] < 160 && d[i + 2] < 175 && d[i + 1] - d[i] > 10; // 글자·진한 테두리의 청록색
            // 글자: 가운데(육각형 테두리 안쪽)의 청록색 점
            // 강화 화면에서는 아래쪽이 띠(빨강 MAX 띠, 청록 띠)에 가려짐: 띠가 시작되는 줄을 찾아 그 위만 봄
            let cut = 52;
            for (let y = 38; y < 52; y++) {
                let red = 0, teal = 0;
                for (let x = 24; x < 49; x++) {
                    const i = (y * S + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
                    if (r > 180 && g < 150 && b < 130 && r - b > 70) red++;
                    else if (g > r + 20 && b > r + 20 && r < 150) teal++;
                }
                if (red >= 18 || teal >= 22) { cut = y; break; }
            }
            const points = [];
            for (let y = 21; y < cut; y++) for (let x = 23; x < 50; x++) if (isInk((y * S + x) * 4)) points.push([x, y]);
            let boxTop = 99, boxBottom = 0;
            points.forEach(p => { boxTop = Math.min(boxTop, p[1]); boxBottom = Math.max(boxBottom, p[1]); });
            // 숫자 읽기. points: 숫자로 볼 청록색 점들
            const readDigit = pts => {
                let top = 99, bottom = 0;
                pts.forEach(p => { top = Math.min(top, p[1]); bottom = Math.max(bottom, p[1]); });
                // 보이는 높이가 숫자 전체(약 26)보다 꽤 작으면 가려진 것으로 보고, 보이는 윗부분만 견본의 윗부분과 비교
                const isCovered = pts.length > 0 && cut - top < 23;
                const bmp = isCovered ? this.normalizeGlyph(pts, DIGIT_HEIGHT) : this.normalizeGlyph(pts);
                const visibleRows = isCovered ? Math.max(8, bottom - top) : 0;
                let best = 0, bestScore = 0, second = 0;
                const all = {};
                if (bmp) {
                    Object.keys(DIGIT_TEMPLATES).forEach(key => {
                        const score = this.glyphSimilarity(bmp, DIGIT_TEMPLATES[key], visibleRows);
                        all[key] = Number(score.toFixed(2));
                        if (score > bestScore) { second = bestScore; bestScore = score; best = Number(key); }
                        else if (score > second) second = score;
                    });
                    if (isCovered ? (bestScore < 0.7 || bestScore - second < 0.03) : (bestScore < 0.55 || bestScore - second < 0.1)) best = 0;
                }
                return { digit: best, digitScore: bestScore, bitmap: bmp, covered: isCovered, allScores: all };
            };
            let read = readDigit(points);
            if (!read.digit) {
                // 소용돌이 테두리 같은 다른 선이 섞였을 수 있음: 이어진 덩어리 중 가운데 것만 골라 다시 읽음
                const alt = readDigit(this.centerBlob(d, S, cut, isInk));
                if (alt.digit) read = alt;
            }
            const { digit, digitScore, bitmap, covered, allScores } = read;
            // 소용돌이(초각성 쪽) 판별: 보통 육각형 안쪽은 노랑·분홍빛, 소용돌이 안쪽은 희고 푸른빛.
            // 표시가 깜빡여서 진할 때와 흐릴 때가 있으므로 테두리가 진한지에 따라 기준을 달리함
            let warm = 0, inner = 0, ink = 0, ring = 0;
            for (let y = 4; y < (covered ? cut - 1 : 68); y++) for (let x = 4; x < 68; x++) {
                const dist = Math.hypot(x - 36, y - 36), i = (y * S + x) * 4;
                if (dist >= 18 && dist < 28) { ring++; if (isInk(i)) ink++; }
                if (dist <= 7 || dist >= 17) continue;
                const r = d[i], g = d[i + 1], b = d[i + 2];
                if (r < 150 && g < 170) continue;
                inner++;
                if (r - b > 8 || r - g > 8) warm++;
            }
            const warmRatio = inner ? warm / inner : 1, darkOutline = ring ? ink / ring > 0.15 : false;
            const swirl = darkOutline ? warmRatio < 0.5 : warmRatio < (covered ? 0.2 : 0.06);
            const swirlUnsure = darkOutline ? (warmRatio > 0.42 && warmRatio < 0.58) : (warmRatio > 0.03 && warmRatio < 0.11);
            return { digit, digitScore, swirl, swirlUnsure, warmRatio, darkOutline, inkRatio: ring ? ink / ring : 0, bitmap, cut, boxTop, boxBottom, covered, allScores };
        },

        // 가운데에 가장 가까운 청록색 덩어리(숫자)만 고름
        centerBlob(d, S, cut, isInk) {
            const x0 = 16, x1 = 56, y0 = 16, y1 = Math.min(cut, 60);
            const seen = new Uint8Array(S * S);
            let best = null, bestDist = 1e9;
            for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
                if (seen[y * S + x] || !isInk((y * S + x) * 4)) continue;
                const stack = [[x, y]], blob = [];
                seen[y * S + x] = 1;
                while (stack.length) {
                    const [cx, cy] = stack.pop();
                    blob.push([cx, cy]);
                    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                        const nx = cx + dx, ny = cy + dy;
                        if (nx < x0 || nx >= x1 || ny < y0 || ny >= y1 || seen[ny * S + nx] || !isInk((ny * S + nx) * 4)) continue;
                        seen[ny * S + nx] = 1; stack.push([nx, ny]);
                    }
                }
                if (blob.length < 25) continue;
                let sx = 0, sy = 0, minX = 99, maxX = 0;
                blob.forEach(p => { sx += p[0]; sy += p[1]; minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); });
                if (maxX - minX > 26) continue; // 숫자보다 넓으면 테두리
                const dist = Math.hypot(sx / blob.length - 36, sy / blob.length - 37);
                if (dist < bestDist) { bestDist = dist; best = blob; }
            }
            return best || [];
        },

        // 글자 점들을 20x28 틀에 맞춰 문자열 배열로
        normalizeGlyph(points, fixedHeight) {
            if (points.length < 25) return null;
            const kept = points;
            let minX = 99, maxX = 0, minY = 99, maxY = 0;
            kept.forEach(p => { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); });
            const w = maxX - minX + 1, h = maxY - minY + 1;
            if (h < (fixedHeight ? 10 : 14) || w < 6) return null;
            const GW = 20, GH = 28;
            const grid = Array.from({ length: GH }, () => new Array(GW).fill(0));
            const scale = (GH - 2) / (fixedHeight || h); // 높이에 맞춤(가려진 숫자는 정해진 높이 기준)
            const offX = (GW - w * scale) / 2;
            kept.forEach(p => {
                const gx0 = Math.floor((p[0] - minX) * scale + offX), gy0 = Math.floor((p[1] - minY) * scale + 1);
                const gx1 = Math.floor((p[0] - minX + 1) * scale + offX), gy1 = Math.floor((p[1] - minY + 1) * scale + 1);
                for (let gy = gy0; gy <= Math.min(gy1, GH - 1); gy++) for (let gx = Math.max(gx0, 0); gx <= Math.min(gx1, GW - 1); gx++) grid[gy][gx] = 1;
            });
            return grid.map(row => row.map(v => (v ? '#' : '.')).join(''));
        },

        // rows: 0이면 전체, 아니면 위에서부터 그 줄 수만 비교(가려진 숫자)
        glyphSimilarity(bitmap, templates, rows) {
            if (rows) return this.partialSimilarity(bitmap, templates, Math.min(rows, bitmap.length));
            return this.fullSimilarity(bitmap, templates);
        },

        partialSimilarity(bitmap, templates, limit) {
            let best = 0;
            [].concat(templates).forEach(template => {
                const rows = Array.isArray(template) ? template : [template];
                for (let dy = -1; dy <= 1; dy++) for (let dx = -3; dx <= 3; dx++) {
                    let inter = 0, union = 0;
                    for (let y = 1; y < limit; y++) for (let x = 0; x < bitmap[0].length; x++) {
                        const a = bitmap[y][x] === '#';
                        const ty = y + dy, tx = x + dx;
                        const b = ty >= 0 && ty < rows.length && tx >= 0 && tx < rows[0].length && rows[ty][tx] === '#';
                        if (a && b) inter++;
                        if (a || b) union++;
                    }
                    if (union) best = Math.max(best, inter / union);
                }
            });
            return best;
        },

        fullSimilarity(bitmap, templates) {
            let best = 0;
            [].concat(templates).forEach(template => {
                const rows = Array.isArray(template) ? template : [template];
                for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                    let inter = 0, union = 0;
                    for (let y = 0; y < bitmap.length; y++) for (let x = 0; x < bitmap[0].length; x++) {
                        const a = bitmap[y][x] === '#';
                        const ty = y + dy, tx = x + dx;
                        const b = ty >= 0 && ty < rows.length && tx >= 0 && tx < rows[0].length && rows[ty][tx] === '#';
                        if (a && b) inter++;
                        if (a || b) union++;
                    }
                    if (union) best = Math.max(best, inter / union);
                }
            });
            return best;
        },

        // 캡처 한 장 분석. 반환: { cards: [...], grid } (격자를 못 찾으면 cards는 빈 배열)
        async analyze(source, onCard) {
            if (!this.icons || !this.icons.length) throw new Error('icons not prepared');
            const W = source.naturalWidth || source.width, H = source.naturalHeight || source.height;
            // 너무 큰 캡처는 가로 1206 정도로 줄여서 봄
            const ratio = W > 1500 ? 1206 / W : 1;
            const canvas = makeCanvas(Math.round(W * ratio), Math.round(H * ratio));
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
            const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const grid = this.findGrid(image);
            const cards = [];
            if (!grid) return { cards, grid: null };
            const work = makeCanvas(FINE, FINE);
            for (const y0 of grid.rows) {
                for (const x0 of grid.cols) {
                    if (y0 < 0 || y0 + grid.size * 0.8 > canvas.height) continue;
                    const match = this.matchCard(canvas, x0, y0, grid.size, work);
                    if (match) {
                        const level = this.readLevel(canvas, x0, y0, grid.u, work);
                        // 목록 아래쪽에서 잘린 카드는 레벨 표시가 안 보이므로 건너뜀
                        if (!level.bitmap) { if (onCard) await onCard(); continue; }
                        cards.push(Object.assign(match, { level, x: x0, y: y0 }));
                    }
                    if (onCard) await onCard();
                }
            }
            return { cards, grid };
        },

        // 게임 표시 -> 앱 로스터 레벨. 소용돌이 5 = 초각성(6), 소용돌이 1~4 = 5레벨, 그 외는 숫자 그대로. 못 읽으면 0
        toRosterLevel(level) {
            if (!level || !level.digit) return 0;
            if (level.swirl) return level.digit === 5 ? 6 : 5;
            return level.digit;
        }
    };

    window.RosterCapture = RosterCapture;
})();
