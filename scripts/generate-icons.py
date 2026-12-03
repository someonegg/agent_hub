"""Generate the hive SVG/PNG/ICO icons from shared geometry.

Requires Python 3 and Pillow.
"""
from math import cos, pi, sin, sqrt
from pathlib import Path

from PIL import Image, ImageDraw

BACKGROUND = '#ffffff'
SCALE = 4
CELL_RADIUS = 66
CORNER_RADIUS = 18
SPACING = 170
OPTICAL_OFFSET_Y = -8
FAVICON_SCALE = 1.22
MASKABLE_SCALE = 0.85

# (hi, mid, lo) stops for a subtle top-left to bottom-right tonal shift.
CELL_GRADIENTS = [
    ('#368d85', '#2f7f78', '#256b65'),  # agent (teal)
    ('#46646a', '#3b565c', '#2f464b'),  # node (slate)
    ('#f8b319', '#f0a202', '#dc8f00'),  # hub (amber)
]


def cells():
    """Return (center, (hi, mid, lo)) for the agent, node, and hub cells."""
    offset = SPACING / sqrt(3)
    center_y = 256 + SPACING / (4 * sqrt(3)) + OPTICAL_OFFSET_Y
    centers = [
        (256 - SPACING / 2, center_y + offset / 2),
        (256 + SPACING / 2, center_y + offset / 2),
        (256, center_y - offset),
    ]
    return list(zip(centers, CELL_GRADIENTS))


def hexagon(center, radius=CELL_RADIUS):
    x, y = center
    return [
        (x + radius * cos(angle * pi / 180), y + radius * sin(angle * pi / 180))
        for angle in (-90, -30, 30, 90, 150, 210)
    ]


def parse_hex(color):
    value = color.lstrip('#')
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))


def gradient_box(size, stops):
    """Render a linear gradient matching x1=15%, y1=10% -> x2=85%, y2=90%."""
    width, height = size
    hi, mid, lo = (parse_hex(color) for color in stops)
    grid = 64
    dx, dy = 0.70, 0.80
    denom = dx * dx + dy * dy
    data = bytearray(grid * grid * 3)
    offset = 0
    for py in range(grid):
        ny = (py + 0.5) / grid
        for px in range(grid):
            nx = (px + 0.5) / grid
            t = ((nx - 0.15) * dx + (ny - 0.10) * dy) / denom
            t = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
            if t <= 0.55:
                k = t / 0.55
                a, b = hi, mid
            else:
                k = (t - 0.55) / 0.45
                a, b = mid, lo
            data[offset] = round(a[0] + (b[0] - a[0]) * k)
            data[offset + 1] = round(a[1] + (b[1] - a[1]) * k)
            data[offset + 2] = round(a[2] + (b[2] - a[2]) * k)
            offset += 3
    small = Image.frombytes('RGB', (grid, grid), bytes(data))
    return small.resize((width, height), Image.Resampling.BILINEAR)


def svg():
    defs = []
    polygons = []
    for index, (center, (hi, mid, lo)) in enumerate(cells()):
        grad_id = f'c{index}'
        defs.append(
            f'<linearGradient id="{grad_id}" x1="15%" y1="10%" x2="85%" y2="90%">'
            f'<stop offset="0%" stop-color="{hi}"/>'
            f'<stop offset="55%" stop-color="{mid}"/>'
            f'<stop offset="100%" stop-color="{lo}"/>'
            f'</linearGradient>'
        )
        points = ' '.join(f'{x:.1f},{y:.1f}' for x, y in hexagon(center))
        polygons.append(
            f'<polygon points="{points}" fill="url(#{grad_id})" stroke="url(#{grad_id})"/>'
        )
    transform = f'translate(256 256) scale({FAVICON_SCALE}) translate(-256 -256)'
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>{''.join(defs)}</defs>
  <g stroke-width="{CORNER_RADIUS * 2}" stroke-linejoin="round" transform="{transform}">{''.join(polygons)}</g>
</svg>
'''


def canvas(background, scale=1.0):
    size = 512 * SCALE
    image = Image.new('RGBA', (size, size), background)

    def point(x, y):
        return ((256 + (x - 256) * scale) * SCALE, (256 + (y - 256) * scale) * SCALE)

    # A rounded hexagon is the polygon plus a round-joined stroke, as in the SVG.
    corner = CORNER_RADIUS * scale * SCALE
    for center, stops in cells():
        vertices = [point(x, y) for x, y in hexagon(center)]
        mask = Image.new('L', (size, size), 0)
        draw = ImageDraw.Draw(mask)
        draw.polygon(vertices, fill=255)
        draw.line(vertices + vertices[:1], fill=255, width=round(corner * 2))
        for x, y in vertices:
            draw.ellipse((x - corner, y - corner, x + corner, y + corner), fill=255)
        bbox = mask.getbbox()
        x0, y0, x1, y1 = bbox
        grad = gradient_box((x1 - x0, y1 - y0), stops).convert('RGBA')
        grad.putalpha(mask.crop(bbox))
        image.alpha_composite(grad, (x0, y0))
    return image


def main():
    directory = Path(__file__).resolve().parents[1] / 'public'
    (directory / 'icons').mkdir(parents=True, exist_ok=True)
    (directory / 'favicon.svg').write_text(svg())

    def resized(image, size):
        return image.resize((size, size), Image.Resampling.LANCZOS)

    opaque = canvas(BACKGROUND).convert('RGB')
    for size, name in [
        (192, 'icons/icon-192.png'),
        (512, 'icons/icon-512.png'),
        (180, 'apple-touch-icon.png'),
    ]:
        resized(opaque, size).save(directory / name)
    # Keep the mark inside the maskable safe zone (a centered 40% radius circle).
    resized(canvas(BACKGROUND, MASKABLE_SCALE).convert('RGB'), 512).save(
        directory / 'icons/icon-maskable-512.png')

    # Browser tabs get a compact, transparent, frameless mark.
    transparent = canvas((0, 0, 0, 0), FAVICON_SCALE)
    # Supply independently downsampled frames, avoiding an extra resize from 64px.
    frames = [resized(transparent, size) for size in (16, 32, 48, 64)]
    frames[-1].save(
        directory / 'favicon.ico',
        append_images=frames[:-1],
        sizes=[frame.size for frame in frames],
    )


if __name__ == '__main__':
    main()
