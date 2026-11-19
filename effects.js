/** @file Shaders that round windows and hide their shadow under them. */
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

// Clutter pads the texture of an effect around the actor's paint volume by
// this many pixels on the top and left (see clutter_actor_box_enlarge_for_effects).
const TEXTURE_PADDING = 2;

// All coordinates are in pixels of the texture the effect paints: size is its
// size and bounds are relative to its top left corner.
// roundedBox() returns how much of the pixel at p lies inside the rounded
// rectangle b (left, top, right, bottom), antialiased over one pixel.
// Corners are superellipses with exponent n: 2 is a circle, higher values
// give the smoother squircle shape.
const COMMON = `
uniform vec2 size;
uniform vec4 bounds;
uniform float radius;
uniform float exponent;

float roundedBox(vec2 p, vec4 b, float r, float n) {
    vec2 halfSize = (b.zw - b.xy) * 0.5;
    vec2 q = abs(p - (b.xy + b.zw) * 0.5) - halfSize + r;
    float d;
    if (q.x <= 0.0 || q.y <= 0.0)
        d = max(q.x, q.y) - r;
    else if (n <= 2.0)
        d = length(q) - r;
    else
        d = pow(pow(q.x, n) + pow(q.y, n), 1.0 / n) - r;
    return clamp(0.5 - d, 0.0, 1.0);
}
`;

// The border is painted inside the window.
const WINDOW_DECLARATIONS = `${COMMON}
uniform float borderWidth;
uniform vec4 borderColor;
`;

const WINDOW_CODE = `
vec2 p = cogl_tex_coord0_in.xy * size;
vec4 color = cogl_color_out;
float window = roundedBox(p, bounds, radius, exponent);
if (borderWidth > 0.0) {
    float w = borderWidth;
    float inner = roundedBox(p, bounds + vec4(w, w, -w, -w), max(radius - w, 0.0), exponent);
    vec4 border = mix(color, vec4(borderColor.rgb, 1.0), borderColor.a);
    cogl_color_out = color * inner + border * (window - inner);
} else {
    cogl_color_out = color * window;
}
`;

const SHADOW_CODE = `
vec2 p = cogl_tex_coord0_in.xy * size;
cogl_color_out *= 1.0 - roundedBox(p, bounds, radius, exponent);
`;

const ShaderEffect = GObject.registerClass(class ShaderEffect extends Shell.GLSLEffect {
    /**
     * @param {() => Object<string, number[]>} getUniforms - Called before every
     *   paint. Returns the uniforms, with bounds in pixels of the actor.
     */
    constructor(getUniforms) {
        super();
        this._getUniforms = getUniforms;
    }

    /** @param {Object<string, number[]>} values - Uniform values by name. */
    setUniforms(values) {
        this._locations ??= {};
        for (const [name, value] of Object.entries(values)) {
            this._locations[name] ??= this.get_uniform_location(name);
            this.set_uniform_float(this._locations[name], value.length, value);
        }
    }

    /**
     * Logs an error once per effect. Paint runs every frame, so logging
     * every time would flood the journal and stutter the Shell.
     *
     * @param {Error} error - The error.
     * @param {string} message - What failed.
     */
    _logOnce(error, message) {
        if (this._loggedError)
            return;
        this._loggedError = true;
        logError(error, `Border Radius Manager: ${message}`);
    }

    vfunc_paint_target(node, paintContext) {
        // Never throw here: on failure, paint with the last uniforms.
        try {
            this._updateUniforms();
        } catch (e) {
            this._logOnce(e, 'could not update shader uniforms');
        }
        super.vfunc_paint_target(node, paintContext);
    }

    _updateUniforms() {
        const actor = this.actor;
        const [ok, width, height] = this.get_target_size();
        if (!actor || !ok)
            return;
        // Uniforms are computed here because only at paint time the
        // surface is guaranteed to have its final size.
        const uniforms = this._getUniforms();
        // The texture covers the paint volume, which is larger than the actor
        // when subsurfaces stick out of it, like the title bar and shadow
        // libdecor adds to SDL apps. Without a paint volume Clutter uses
        // the allocation, whose origin is 0,0 in actor coordinates.
        const origin = actor.get_paint_volume()?.get_origin() ?? {x: 0, y: 0};
        const scale = Math.ceil(actor.get_resource_scale()) || 1;
        const padding = TEXTURE_PADDING / scale;
        const [x1, y1, x2, y2] = uniforms.bounds;
        const x = padding - origin.x;
        const y = padding - origin.y;
        this.setUniforms({
            ...uniforms,
            size: [width / scale, height / scale],
            bounds: [x1 + x, y1 + y, x2 + x, y2 + y],
        });
    }
});

export const WindowEffect = GObject.registerClass(class WindowEffect extends ShaderEffect {
    vfunc_build_pipeline() {
        this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, WINDOW_DECLARATIONS, WINDOW_CODE, false);
    }

    vfunc_paint_target(node, paintContext) {
        // The window is rendered into a full-size texture first. The
        // overview, Alt+Tab and workspace thumbnails draw that texture
        // scaled down, so mipmaps keep them as sharp as GNOME's own
        // previews. At full size the first mipmap level is used.
        try {
            this.get_pipeline()?.set_layer_filters(0,
                Cogl.PipelineFilter.LINEAR_MIPMAP_LINEAR, Cogl.PipelineFilter.LINEAR);
        } catch (e) {
            this._logOnce(e, 'could not set mipmap filters');
        }
        super.vfunc_paint_target(node, paintContext);
    }
});

/** Hides the part of the shadow that lies under the window. */
export const ShadowMaskEffect = GObject.registerClass(class ShadowMaskEffect extends ShaderEffect {
    vfunc_build_pipeline() {
        this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, COMMON, SHADOW_CODE, false);
    }
});
