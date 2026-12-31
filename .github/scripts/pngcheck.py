import sys, zlib, struct

# Lit /tmp/shot.png (capture émulateur) et affiche, en pour mille, la part
# de pixels "clairs" (luminance > 48). Une UI rendue (logo, textes, barre)
# dépasse largement quelques pour mille ; un écran uniforme sombre
# (WebView pleine écran jamais rendue, splash bloqué) reste à ~0.

def decode_png(path):
    data = open(path, 'rb').read()
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        return None
    pos = 8
    idat = b''
    w = h = depth = ctype = interlace = None
    while pos < len(data):
        ln = struct.unpack('>I', data[pos:pos + 4])[0]
        typ = data[pos + 4:pos + 8]
        chunk = data[pos + 8:pos + 8 + ln]
        if typ == b'IHDR':
            w, h, depth, ctype, _comp, _filt, interlace = struct.unpack('>IIBBBBB', chunk)
        elif typ == b'IDAT':
            idat += chunk
        elif typ == b'IEND':
            break
        pos += 12 + ln
    if depth != 8 or interlace != 0 or ctype not in (2, 6):
        return None
    bpp = 3 if ctype == 2 else 4
    raw = zlib.decompress(idat)
    stride = w * bpp
    out = bytearray(h * stride)
    prev = bytearray(stride)
    p = 0
    for y in range(h):
        f = raw[p]; p += 1
        line = bytearray(raw[p:p + stride]); p += stride
        if f == 1:
            for i in range(bpp, stride):
                line[i] = (line[i] + line[i - bpp]) & 0xFF
        elif f == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif f == 3:
            for i in range(stride):
                a = line[i - bpp] if i >= bpp else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 0xFF
        elif f == 4:
            for i in range(stride):
                a = line[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                pp = a + b - c
                pa, pb, pc = abs(pp - a), abs(pp - b), abs(pp - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 0xFF
        out[y * stride:(y + 1) * stride] = line
        prev = line
    return w, h, bpp, out

res = decode_png('/tmp/shot.png')
if res is None:
    print('?')
    sys.exit(0)
w, h, bpp, px = res
total = w * h
clear = 0
for i in range(0, len(px), bpp):
    lum = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) // 1000
    if lum > 48:
        clear += 1
print(clear * 1000 // max(total, 1))
