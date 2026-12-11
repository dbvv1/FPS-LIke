# First-Person RX-24 Tactical Carbine & Forearm Armature Rig (`fp_rx24_rig.glb`)

- **Authoring Toolchain**: Blender 4.5 LTS headless pipeline (`blender --background --python tools/blender/build_fp_arms_and_weapons.py`) + isotropic conformal 16-bit `KHR_mesh_quantization` & `EXT_meshopt_compression`.
- **Geometry & Rig**: `33,868` beveled hard-surface & Catmull-Clark subdivided triangles bound to `FP_Armature` (`skins[0]`) with keyframed skeletal glTF clips (`idle`, `fire`, `reload`), canonical attachment sockets (`Muzzle_Socket`, `Sight_Aim_Socket`, `Grip_R_Socket`, `Mag_Grab_Socket`), beveled `p9-aaa-root` sidearm, and `relay-beacon-root`.
- **PBR Atlas**: Embedded `1024x1024` 6-zone BaseColor, OpenGL `+Y` Tangent-Space Normal, and Packed Linear ORM (`R=AO, G=Roughness, B=Metallic`).
- **License**: `CC0 1.0` procedural/Blender original build (see [LICENSE.md](LICENSE.md)).
