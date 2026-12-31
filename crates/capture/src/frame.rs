use std::io::Cursor;

use lsr_core::geometry::{clamp_rect, Rect};

use crate::CaptureError;

/// Raw RGBA8 screenshot frame with display scale metadata.
#[derive(Debug, Clone)]
pub struct CaptureFrame {
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    pub display_id: u32,
    /// Tightly packed RGBA8 pixel data (`width * height * 4` bytes).
    pub rgba: Vec<u8>,
}

impl CaptureFrame {
    /// Crop a physical-pixel rectangle from this frame.
    pub fn crop(&self, region: Rect) -> Result<Self, CaptureError> {
        if self.width == 0 || self.height == 0 {
            return Err(CaptureError::InvalidRegion("empty source frame".into()));
        }
        let clamped = clamp_rect(region, self.width, self.height);
        let mut out = vec![0u8; (clamped.width * clamped.height * 4) as usize];
        let src_stride = (self.width * 4) as usize;
        let dst_stride = (clamped.width * 4) as usize;

        for row in 0..clamped.height as usize {
            let src_y = clamped.y as usize + row;
            let src_offset = src_y * src_stride + (clamped.x as usize * 4);
            let dst_offset = row * dst_stride;
            out[dst_offset..dst_offset + dst_stride]
                .copy_from_slice(&self.rgba[src_offset..src_offset + dst_stride]);
        }

        Ok(Self {
            width: clamped.width,
            height: clamped.height,
            scale_factor: self.scale_factor,
            display_id: self.display_id,
            rgba: out,
        })
    }

    /// Downscale a HiDPI (e.g. 2x Retina) frame to 1x logical dimensions using 2x2 box averaging.
    pub fn downscale_to_1x(&self) -> Self {
        if self.scale_factor <= 1.05 || self.width < 2 || self.height < 2 {
            return self.clone();
        }
        let new_w = ((self.width as f64) / self.scale_factor).round().max(1.0) as u32;
        let new_h = ((self.height as f64) / self.scale_factor).round().max(1.0) as u32;
        let mut out = vec![0u8; (new_w * new_h * 4) as usize];

        for y in 0..new_h {
            let sy = ((y as f64) * self.scale_factor).floor() as u32;
            let sy1 = (sy + 1).min(self.height - 1);
            for x in 0..new_w {
                let sx = ((x as f64) * self.scale_factor).floor() as u32;
                let sx1 = (sx + 1).min(self.width - 1);

                let idx = |px: u32, py: u32| ((py * self.width + px) * 4) as usize;
                let p00 = idx(sx, sy);
                let p10 = idx(sx1, sy);
                let p01 = idx(sx, sy1);
                let p11 = idx(sx1, sy1);

                let dst = ((y * new_w + x) * 4) as usize;
                for c in 0..4 {
                    let sum = self.rgba[p00 + c] as u32
                        + self.rgba[p10 + c] as u32
                        + self.rgba[p01 + c] as u32
                        + self.rgba[p11 + c] as u32;
                    out[dst + c] = ((sum + 2) / 4) as u8;
                }
            }
        }

        Self {
            width: new_w,
            height: new_h,
            scale_factor: 1.0,
            display_id: self.display_id,
            rgba: out,
        }
    }

    /// Encode to PNG with explicit sRGB chunk and `pHYs` DPI metadata so HiDPI captures
    /// paste at logical size and render with consistent colors across Slack/GitHub.
    pub fn to_png_bytes(&self) -> Result<Vec<u8>, CaptureError> {
        let mut buf = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut buf, self.width, self.height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.set_compression(png::Compression::Fast);
            // Embed sRGB intent = Perceptual
            encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
            // Embed pHYs pixels-per-meter (72 DPI = 2835 ppm; 144 DPI = 5669 ppm for 2x Retina)
            let ppm = (2835.0 * self.scale_factor.max(1.0)).round() as u32;
            encoder.set_pixel_dims(Some(png::PixelDimensions {
                xppu: ppm,
                yppu: ppm,
                unit: png::Unit::Meter,
            }));

            let mut writer = encoder
                .write_header()
                .map_err(|e| CaptureError::Image(e.to_string()))?;
            writer
                .write_image_data(&self.rgba)
                .map_err(|e| CaptureError::Image(e.to_string()))?;
        }
        Ok(buf)
    }

    /// Decode PNG bytes into a `CaptureFrame` (normalizing RGB/RGBA to RGBA8).
    pub fn from_png_bytes(
        bytes: &[u8],
        display_id: u32,
        scale_factor: f64,
    ) -> Result<Self, CaptureError> {
        let mut decoder = png::Decoder::new(Cursor::new(bytes));
        decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = decoder
            .read_info()
            .map_err(|e| CaptureError::Image(e.to_string()))?;
        let mut raw = vec![0u8; reader.output_buffer_size()];
        let info = reader
            .next_frame(&mut raw)
            .map_err(|e| CaptureError::Image(e.to_string()))?;
        let slice = &raw[..info.buffer_size()];

        let rgba = match info.color_type {
            png::ColorType::Rgba => slice.to_vec(),
            png::ColorType::Rgb => {
                let mut out = Vec::with_capacity((info.width * info.height * 4) as usize);
                for px in slice.as_chunks::<3>().0 {
                    out.extend_from_slice(&[px[0], px[1], px[2], 255]);
                }
                out
            }
            png::ColorType::Grayscale => {
                let mut out = Vec::with_capacity((info.width * info.height * 4) as usize);
                for &g in slice {
                    out.extend_from_slice(&[g, g, g, 255]);
                }
                out
            }
            png::ColorType::GrayscaleAlpha => {
                let mut out = Vec::with_capacity((info.width * info.height * 4) as usize);
                for px in slice.as_chunks::<2>().0 {
                    out.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
                }
                out
            }
            other => {
                return Err(CaptureError::Image(format!(
                    "unsupported PNG color type: {other:?}"
                )));
            }
        };

        Ok(Self {
            width: info.width,
            height: info.height,
            scale_factor,
            display_id,
            rgba,
        })
    }
}
