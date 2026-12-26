@tool
class_name SpriteStack2D
extends Node2D
## Drop-in Godot 4 renderer for ply2d horizontal slice strips.
## Assign a `*_slices.png` texture (imported nearest-neighbor) or call `load_manifest("res://car.stack.json")`.

@export_group("Source")
## Horizontal strip containing `slices` equal-width frames, ground layer first.
@export var sheet: Texture2D:
	set(v):
		sheet = v
		queue_redraw()

## Number of horizontal frames in `sheet`.
@export_range(1, 256, 1) var slices: int = 16:
	set(v):
		slices = maxi(1, v)
		queue_redraw()

@export_group("Transform")
## Yaw rotation around the vertical axis, in radians.
@export var yaw: float = 0.0:
	set(v):
		if not is_equal_approx(yaw, v):
			yaw = v
			queue_redraw()

## Vertical orthographic pitch squash in `(0.1..1.0]`.
@export_range(0.1, 1.0, 0.01) var squash: float = 0.68:
	set(v):
		squash = clampf(v, 0.1, 1.0)
		queue_redraw()

## Vertical pixel spacing per slice.
@export_range(0.1, 4.0, 0.05) var spacing: float = 1.0:
	set(v):
		spacing = maxf(0.1, v)
		queue_redraw()

## Multiplicative slice separation for exploded views.
@export_range(0.1, 8.0, 0.05) var spread: float = 1.0:
	set(v):
		spread = maxf(0.1, v)
		queue_redraw()

@export_group("Motion")
## Continuous yaw spin in radians/sec (disabled in the editor; idle nodes cost zero CPU).
@export var auto_spin: float = 0.0:
	set(v):
		auto_spin = v
		_sync_process()

@export_group("Appearance")
## Subtle darkening applied toward the bottom slice for vertical readability.
@export_range(0.0, 0.5, 0.01) var height_shade: float = 0.12:
	set(v):
		height_shade = clampf(v, 0.0, 0.5)
		queue_redraw()

@export_group("Shadow")
## Draw a projected ground shadow behind the stack.
@export var shadow: bool = true:
	set(v):
		shadow = v
		queue_redraw()

## Multiplicative tint and opacity of the projected ground shadow.
@export var shadow_color: Color = Color(0.08, 0.1, 0.14, 0.28):
	set(v):
		shadow_color = v
		queue_redraw()

## Horizontal/vertical shadow offset per unit of slice height.
@export var shadow_offset: Vector2 = Vector2(0.4, 0.22):
	set(v):
		shadow_offset = v
		queue_redraw()

var _initial_yaw: float = 0.0
var _spread_offset: float = 0.0
var _spread_vel: float = 0.0


func _ready() -> void:
	texture_filter = CanvasItem.TEXTURE_FILTER_NEAREST
	_initial_yaw = yaw
	_sync_process()


func _sync_process() -> void:
	var spinning := not Engine.is_editor_hint() and not is_zero_approx(auto_spin)
	var springing := absf(_spread_offset) > 0.001 or absf(_spread_vel) > 0.001
	set_process(spinning or springing)


func _process(delta: float) -> void:
	var dt := clampf(delta, 0.0, 0.05)
	if not Engine.is_editor_hint() and not is_zero_approx(auto_spin):
		yaw = wrapf(yaw + auto_spin * dt, -PI, PI)

	if absf(_spread_offset) > 0.001 or absf(_spread_vel) > 0.001:
		var omega := TAU * 3.2
		var accel := -omega * omega * _spread_offset - 2.0 * 0.42 * omega * _spread_vel
		_spread_vel += accel * dt
		_spread_offset += _spread_vel * dt
		if _spread_offset < 0.0:
			_spread_offset = 0.0
			_spread_vel = absf(_spread_vel) * 0.2
		queue_redraw()
	else:
		_spread_offset = 0.0
		_spread_vel = 0.0

	_sync_process()


## Load a `ply2d-stack/1` JSON manifest written by `ply2d convert` and assign `sheet` and `slices`.
func load_manifest(path: String) -> Error:
	var text := FileAccess.get_file_as_string(path)
	if text.is_empty():
		var open_err := FileAccess.get_open_error()
		return ERR_PARSE_ERROR if open_err == OK else open_err

	var parsed: Variant = JSON.parse_string(text)
	if typeof(parsed) != TYPE_DICTIONARY:
		return ERR_PARSE_ERROR

	var data := parsed as Dictionary
	var files_v: Variant = data.get("files")
	if typeof(files_v) != TYPE_DICTIONARY or not (files_v as Dictionary).has("slices"):
		return ERR_INVALID_DATA

	var count := int(data.get("slices", 0))
	if count < 1 and typeof(data.get("size")) == TYPE_ARRAY and (data["size"] as Array).size() >= 3:
		count = int((data["size"] as Array)[2])
	if count < 1:
		return ERR_INVALID_DATA

	var tex_path := path.get_base_dir().path_join(String((files_v as Dictionary)["slices"]))
	var tex := ResourceLoader.load(tex_path) as Texture2D
	if tex == null:
		return ERR_FILE_NOT_FOUND

	sheet = tex
	slices = count
	return OK


## Trigger a damped spring burst separating slices vertically.
func explode(strength: float = 14.0) -> void:
	_spread_vel = strength
	_sync_process()


## Restore initial yaw and settle any active explode burst.
func reset_pose() -> void:
	yaw = _initial_yaw
	_spread_offset = 0.0
	_spread_vel = 0.0
	_sync_process()
	queue_redraw()


func _draw() -> void:
	if sheet == null:
		return
	var tex_w := sheet.get_width()
	if tex_w % slices != 0:
		push_warning("SpriteStack2D: texture width %d is not divisible by slices=%d" % [tex_w, slices])
		return

	var w := float(tex_w) / float(slices)
	var h := float(sheet.get_height())
	var rect := Rect2(-w * 0.5, -h * 0.5, w, h)
	var total_spread := maxf(0.1, spread + _spread_offset)
	var spin := Transform2D(yaw, Vector2.ZERO)

	if shadow:
		# The shadow layers overlap, so each gets the share that adds up to the requested opacity.
		# Past 16 layers each would be too faint for 8-bit colour, so taller stacks skip slices.
		var stride := ceili(slices / 16.0)
		var layer_shadow := Color(shadow_color, 1.0 - pow(1.0 - clampf(shadow_color.a, 0.0, 1.0), 1.0 / ceilf(float(slices) / stride)))
		for z in range(0, slices, stride):
			var lift := float(z) * spacing * total_spread
			var off := Vector2(roundf(lift * shadow_offset.x), roundf(lift * shadow_offset.y * squash))
			var xform := Transform2D(Vector2(1.0, 0.0), Vector2(0.0, squash), off) * spin
			draw_set_transform_matrix(xform)
			draw_texture_rect_region(sheet, rect, Rect2(float(z) * w, 0.0, w, h), layer_shadow)

	for z in slices:
		var t := float(z) / float(maxi(1, slices - 1))
		var shade := 1.0 - height_shade * (1.0 - t)
		var tint := Color(shade, shade, shade, 1.0)
		var lift := roundf(float(z) * spacing * total_spread)
		var xform := Transform2D(Vector2(1.0, 0.0), Vector2(0.0, squash), Vector2(0.0, -lift)) * spin
		draw_set_transform_matrix(xform)
		draw_texture_rect_region(sheet, rect, Rect2(float(z) * w, 0.0, w, h), tint)

	draw_set_transform_matrix(Transform2D.IDENTITY)
