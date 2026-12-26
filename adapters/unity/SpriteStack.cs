using System;
using UnityEngine;

namespace Ply2D
{
    /// <summary>
    /// Drop-in Unity renderer for ply2d horizontal slice strips.
    /// Import <c>*_slices.png</c> with Filter Mode = Point (no filter) and Compression = None.
    /// Each slice rotates inside a Y-squashed parent pivot so turning never shears orthogonally.
    /// Shadows use multiplicative tinting on the default SpriteRenderer material (no custom shader required).
    /// </summary>
    [DisallowMultipleComponent]
    [ExecuteAlways]
    public class SpriteStack : MonoBehaviour
    {
        private const float SpringOmega = Mathf.PI * 2f * 3.2f;
        private const float SpringZeta = 0.42f;
        private const string SlicePivotPrefix = "SlicePivot_";
        private const string ShadowPivotPrefix = "ShadowPivot_";

        [Serializable]
        private struct StackManifest
        {
            public int slices;
            public int[] size;
        }

        [Header("Source")]
        [Tooltip("Horizontal slice strip with equal-width frames, ground layer first.")]
        public Texture2D sliceStrip;

        [Tooltip("Optional ply2d-stack/1 JSON manifest written by `ply2d convert`; overrides `slices` when valid.")]
        public TextAsset manifest;

        [Min(1)]
        public int slices = 16;

        [Min(1f)]
        public float pixelsPerUnit = 16f;

        [Header("Transform")]
        [Tooltip("Yaw rotation around the vertical axis, in degrees.")]
        public float yawDegrees;

        [Range(0.1f, 1f)]
        public float squash = 0.68f;

        [Min(0.1f)]
        public float spacing = 1f;

        [Min(0.1f)]
        public float spread = 1f;

        [Header("Motion")]
        [Tooltip("Continuous yaw spin in degrees/sec while playing.")]
        public float autoSpinDegrees;

        [Header("Appearance")]
        [Range(0f, 0.5f)]
        public float heightShade = 0.12f;

        public int baseSortingOrder;
        public string sortingLayerName = "Default";

        [Header("Shadow")]
        public bool shadow = true;
        public Color shadowColor = new Color(0.08f, 0.1f, 0.14f, 0.28f);
        public Vector2 shadowOffset = new Vector2(0.4f, 0.22f);

        private GameObject[] _spawnedRoots;
        private Sprite[] _createdSprites;
        private Transform[] _slicePivots;
        private Transform[] _sliceLayers;
        private SpriteRenderer[] _sliceRenderers;
        private Transform[] _shadowPivots;
        private Transform[] _shadowLayers;
        private SpriteRenderer[] _shadowRenderers;

        private Texture2D _builtTex;
        private int _builtCount;
        private float _builtPpu;
        private bool _builtShadow;
        private bool _dirty = true;
        private bool _capturedInitial;
        private float _initialYawDegrees;
        private float _spreadOffset;
        private float _spreadVel;

        /// <summary>Yaw rotation in radians (mirrors <see cref="yawDegrees"/>).</summary>
        public float YawRadians
        {
            get => yawDegrees * Mathf.Deg2Rad;
            set => yawDegrees = value * Mathf.Rad2Deg;
        }

        private void Awake() => _capturedInitial = false;

        private void OnEnable()
        {
            if (!_capturedInitial)
            {
                _initialYawDegrees = yawDegrees;
                _capturedInitial = true;
            }
            _dirty = true;
            RebuildIfNeeded();
        }

        private void OnValidate()
        {
            slices = Mathf.Max(1, slices);
            pixelsPerUnit = Mathf.Max(1f, pixelsPerUnit);
            squash = Mathf.Clamp(squash, 0.1f, 1f);
            spacing = Mathf.Max(0.1f, spacing);
            spread = Mathf.Max(0.1f, spread);
            heightShade = Mathf.Clamp(heightShade, 0f, 0.5f);
            _dirty = true;
        }

        private void OnDisable() => ClearLayers();
        private void OnDestroy() => ClearLayers();

        /// <summary>Trigger a damped spring burst separating slices vertically.</summary>
        public void Explode(float strength = 14f) => _spreadVel = strength;

        /// <summary>Restore initial yaw and settle any active explode burst.</summary>
        public void ResetPose()
        {
            yawDegrees = _initialYawDegrees;
            _spreadOffset = 0f;
            _spreadVel = 0f;
            ApplyTransform();
        }

        private int ResolveSliceCount()
        {
            if (manifest != null && !string.IsNullOrEmpty(manifest.text))
            {
                var parsed = JsonUtility.FromJson<StackManifest>(manifest.text);
                if (parsed.slices > 0) return parsed.slices;
                if (parsed.size != null && parsed.size.Length >= 3 && parsed.size[2] > 0) return parsed.size[2];
            }
            return Mathf.Max(1, slices);
        }

        /// <summary>Rebuild generated slice and shadow child pivots when source settings change.</summary>
        public void RebuildIfNeeded()
        {
            int count = ResolveSliceCount();
            slices = count;
            if (sliceStrip == null || count < 1)
            {
                ClearLayers();
                return;
            }

            if (_sliceLayers != null &&
                _builtCount == count &&
                _builtTex == sliceStrip &&
                Mathf.Approximately(_builtPpu, pixelsPerUnit) &&
                _builtShadow == shadow)
            {
                ApplyTransform();
                return;
            }

            ClearLayers();

            int w = sliceStrip.width / count;
            int h = sliceStrip.height;
            if (w <= 0 || sliceStrip.width % count != 0)
            {
                Debug.LogWarning($"SpriteStack: texture width {sliceStrip.width} is not divisible by slices={count}.", this);
                return;
            }

            _createdSprites = new Sprite[count];
            _slicePivots = new Transform[count];
            _sliceLayers = new Transform[count];
            _sliceRenderers = new SpriteRenderer[count];
            _shadowPivots = shadow ? new Transform[count] : null;
            _shadowLayers = shadow ? new Transform[count] : null;
            _shadowRenderers = shadow ? new SpriteRenderer[count] : null;
            _spawnedRoots = new GameObject[shadow ? count * 2 : count];

            int rootIdx = 0;
            for (int z = 0; z < count; z++)
            {
                var sprite = Sprite.Create(
                    sliceStrip,
                    new Rect(z * w, 0, w, h),
                    new Vector2(0.5f, 0.5f),
                    pixelsPerUnit,
                    0,
                    SpriteMeshType.FullRect);
                sprite.hideFlags = HideFlags.DontSave;
                _createdSprites[z] = sprite;

                if (shadow && z % ShadowStride(count) == 0)
                {
                    var sPivot = CreateLayer(ShadowPivotPrefix + z, $"Shadow_{z}", sprite, out var sLayer, out var sSr);
                    _shadowPivots[z] = sPivot;
                    _shadowLayers[z] = sLayer;
                    _shadowRenderers[z] = sSr;
                    _spawnedRoots[rootIdx++] = sPivot.gameObject;
                }

                var pivot = CreateLayer(SlicePivotPrefix + z, $"Slice_{z}", sprite, out var layer, out var sr);
                _slicePivots[z] = pivot;
                _sliceLayers[z] = layer;
                _sliceRenderers[z] = sr;
                _spawnedRoots[rootIdx++] = pivot.gameObject;
            }

            _builtCount = count;
            _builtTex = sliceStrip;
            _builtPpu = pixelsPerUnit;
            _builtShadow = shadow;
            ApplyTransform();
        }

        /// <summary>Every how many slices one casts a shadow: past 16 layers each would be too faint for 8-bit colour.</summary>
        private static int ShadowStride(int count) => Mathf.CeilToInt(count / 16f);

        private Transform CreateLayer(string pivotName, string layerName, Sprite sprite, out Transform layer, out SpriteRenderer sr)
        {
            // Rotate child first, then squash Y on parent so turning preserves orthographic shape.
            var pivotGo = new GameObject(pivotName) { hideFlags = HideFlags.DontSave };
            pivotGo.transform.SetParent(transform, false);

            var go = new GameObject(layerName) { hideFlags = HideFlags.DontSave };
            go.transform.SetParent(pivotGo.transform, false);

            sr = go.AddComponent<SpriteRenderer>();
            sr.sprite = sprite;
            layer = go.transform;
            return pivotGo.transform;
        }

        private void ClearLayers()
        {
            if (_spawnedRoots != null)
            {
                for (int i = 0; i < _spawnedRoots.Length; i++) DestroySafe(_spawnedRoots[i]);
                _spawnedRoots = null;
            }

            // Sweep DontSave pivots left behind across an edit-mode domain reload without touching user children.
            for (int i = transform.childCount - 1; i >= 0; i--)
            {
                var child = transform.GetChild(i).gameObject;
                if (child.hideFlags == HideFlags.DontSave &&
                    (child.name.StartsWith(SlicePivotPrefix, StringComparison.Ordinal) ||
                     child.name.StartsWith(ShadowPivotPrefix, StringComparison.Ordinal)))
                {
                    var orphanSr = child.GetComponentInChildren<SpriteRenderer>();
                    if (orphanSr != null && orphanSr.sprite != null && orphanSr.sprite.hideFlags == HideFlags.DontSave)
                    {
                        DestroySafe(orphanSr.sprite);
                    }
                    DestroySafe(child);
                }
            }

            if (_createdSprites != null)
            {
                for (int i = 0; i < _createdSprites.Length; i++) DestroySafe(_createdSprites[i]);
                _createdSprites = null;
            }

            _slicePivots = null;
            _sliceLayers = null;
            _sliceRenderers = null;
            _shadowPivots = null;
            _shadowLayers = null;
            _shadowRenderers = null;
            _builtTex = null;
            _builtCount = 0;
        }

        private static void DestroySafe(UnityEngine.Object obj)
        {
            if (obj == null) return;
            if (Application.isPlaying) Destroy(obj);
            else DestroyImmediate(obj);
        }

        private void LateUpdate()
        {
            if (_dirty)
            {
                _dirty = false;
                RebuildIfNeeded();
            }

            float dt = Mathf.Clamp(Time.deltaTime, 0f, 0.05f);
            if (Application.isPlaying && Mathf.Abs(autoSpinDegrees) > 1e-4f)
            {
                yawDegrees = Mathf.Repeat(yawDegrees + autoSpinDegrees * dt, 360f);
            }

            if (Mathf.Abs(_spreadOffset) > 1e-3f || Mathf.Abs(_spreadVel) > 1e-3f)
            {
                float accel = -SpringOmega * SpringOmega * _spreadOffset - 2f * SpringZeta * SpringOmega * _spreadVel;
                _spreadVel += accel * dt;
                _spreadOffset += _spreadVel * dt;
                if (_spreadOffset < 0f)
                {
                    _spreadOffset = 0f;
                    _spreadVel = Mathf.Abs(_spreadVel) * 0.2f;
                }
            }
            else
            {
                _spreadOffset = 0f;
                _spreadVel = 0f;
            }

            ApplyTransform();
        }

        private void ApplyTransform()
        {
            if (_sliceLayers == null || _slicePivots == null) return;
            int count = _sliceLayers.Length;
            float totalSpread = Mathf.Max(0.1f, spread + _spreadOffset);
            float liftUnit = (spacing * totalSpread) / Mathf.Max(1f, pixelsPerUnit);
            var rot = Quaternion.Euler(0f, 0f, -yawDegrees); // Unity's y points up, ply2d's down
            var scale = new Vector3(1f, squash, 1f);
            int sliceOrderBase = _shadowRenderers != null ? baseSortingOrder + count : baseSortingOrder;
            float denom = Mathf.Max(1, count - 1);
            // The shadow layers overlap, so each gets the share that adds up to the requested opacity.
            var layerShadow = shadowColor;
            layerShadow.a = 1f - Mathf.Pow(1f - Mathf.Clamp01(shadowColor.a), 1f / Mathf.Ceil(count / (float)ShadowStride(count)));

            for (int z = 0; z < count; z++)
            {
                float lift = z * liftUnit;
                if (_shadowPivots != null && _shadowPivots[z] != null)
                {
                    _shadowPivots[z].localPosition = new Vector3(lift * shadowOffset.x, -lift * shadowOffset.y * squash, 0f);
                    _shadowPivots[z].localScale = scale;
                    _shadowLayers[z].localRotation = rot;
                    var sSr = _shadowRenderers[z];
                    sSr.color = layerShadow;
                    sSr.sortingLayerName = sortingLayerName;
                    sSr.sortingOrder = baseSortingOrder + z;
                }

                var pivot = _slicePivots[z];
                var layer = _sliceLayers[z];
                if (pivot == null || layer == null) continue;
                pivot.localPosition = new Vector3(0f, lift, 0f);
                pivot.localScale = scale;
                layer.localRotation = rot;

                var sr = _sliceRenderers[z];
                float shade = 1f - heightShade * (1f - z / denom);
                sr.color = new Color(shade, shade, shade, 1f);
                sr.sortingLayerName = sortingLayerName;
                sr.sortingOrder = sliceOrderBase + z;
            }
        }
    }
}
