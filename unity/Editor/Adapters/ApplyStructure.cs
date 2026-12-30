using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEngine;
using Object = UnityEngine.Object;

namespace F2U
{
    static partial class Apply
    {
        // Only the plan's source id identifies an inherited member. After a
        // structural edit, paths by sibling index no longer identify it.
        static Dictionary<GameObject, GameObject> MembersOf(GameObject host)
        {
            var members = new Dictionary<GameObject, GameObject>();
            var path = PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(host);
            foreach (var child in host.GetComponentsInChildren<Transform>(true))
            {
                var src = PrefabUtility.GetCorrespondingObjectFromSourceAtPath(child.gameObject, path);
                if (src != null) members.Add(src, child.gameObject);
            }
            return members;
        }

        static GameObject Member(GameObject host, string source, Dictionary<string, Object> sources,
            Dictionary<GameObject, GameObject> members)
        {
            if (source != null && sources.TryGetValue(source, out var src) && src is GameObject original &&
                members.TryGetValue(original, out var member) && member != null && member != host)
                return member;
            throw new InvalidOperationException($"Cannot identify inherited member {source} in {host.name}.");
        }

        static void RemoveDefaults(GameObject host, object entry, Dictionary<string, Object> sources, List<Redirect> references)
        {
            var members = MembersOf(host);
            var outgoing = new Dictionary<GameObject, Destination>();
            foreach (var removal in entry.At("removals").Arr())
            {
                var child = Member(host, removal.At("source").Str(), sources, members);
                outgoing.Add(child, Removing(host, removal, sources));
            }
            // A fresh instance cannot have incoming references from the rest
            // of the scene. Its own components can still reference a default.
            RemoveChildren(host, outgoing, references);
        }

        struct Destination
        {
            public string added;
            public GameObject restored, host, source;
            public Dictionary<string, object> removal, previous;
        }

        static Destination Removing(GameObject host, object removal, Dictionary<string, Object> sources) =>
            new Destination {
                host = host, removal = removal.Obj(), added = removal.At("replacement").Str(),
                source = sources[removal.At("source").Str()] as GameObject
            };

        // AskAdd serialized the ledger before inspecting actual component
        // references. Preserve just the fields we cleared, for a later revert.
        static string RememberCleared(Dictionary<string, object> answer, string records, List<object> entries)
        {
            if (string.IsNullOrEmpty(records)) return records;
            var cleared = entries.Where(e => e.At("removals").Arr().Any(r => r.At("cleared") != null))
                .ToDictionary(e => e.At("unity").Str(), e => e.At("removals"));
            if (cleared.Count == 0) return records;
            var table = Workspace.TableOf(records);
            foreach (var plan in answer.At("structures").Arr())
            {
                if (table.At("prefabOverrides").At(plan.At("key").Str()) == null) continue;
                foreach (var part in plan.At("added").Arr().Append(plan))
                    if (cleared.TryGetValue(part.At("unity").Str(), out var removals))
                        part.Obj()["removals"] = removals;
                RoundtripActions.RememberStructure(table, plan, id => id);
            }
            return Workspace.PairsText(Workspace.RowsOf(table), table);
        }

        class Redirect
        {
            public Component owner;
            public string property;
            public Destination destination;
            public string member;
            public Type component;
            public string description;
        }

        // A slot's inherited root is identified by the removal itself. For
        // descendants, always go through the default member in the host asset:
        // old template -> default -> new template. Neither hierarchy order
        // nor a display name establishes identity across prefab assets.
        static string TemplateMember(GameObject go, string path) =>
            EditorUtility.IsPersistent(go) ? Gid(go) : string.IsNullOrEmpty(path) ? null :
                Gid(PrefabUtility.GetCorrespondingObjectFromSourceAtPath(go, path));

        static string MappedMember(object removal, string id, bool reverse, string message)
        {
            var map = removal.At("members").Obj();
            var target = reverse ? id : map.At(id).Str();
            if (map == null || string.IsNullOrEmpty(target)) throw new InvalidOperationException(message);
            string source = null;
            foreach (var pair in map)
            {
                if (pair.Value.Str() != target) continue;
                if (source != null) throw new InvalidOperationException(message);
                source = pair.Key;
            }
            if (string.IsNullOrEmpty(source)) throw new InvalidOperationException(message);
            return reverse ? source : target;
        }

        static Component UniqueComponent(GameObject go, Type type)
        {
            var exact = go.GetComponents(type).Where(c => c != null && c.GetType() == type).ToArray();
            return exact.Length == 1 ? exact[0] : null;
        }

        static Redirect Capture(Component owner, string property, Object target, GameObject root, Destination dest)
        {
            var go = target as GameObject ?? ((Component)target).gameObject;
            var message = $"Cannot safely redirect {owner.name}.{property} to a replacement for {go.name} ({target.GetType().Name}).";
            string member = null;
            if (go != root)
            {
                var scope = dest.previous != null ? root : dest.host ?? root;
                var path = PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(scope);
                member = TemplateMember(go, path);
                if (string.IsNullOrEmpty(member)) throw new InvalidOperationException(message);
                if (dest.previous != null) member = MappedMember(dest.previous, member, true, message);
                if (dest.added != null && dest.removal != null)
                    member = MappedMember(dest.removal, member, false, message);
            }
            var type = target is Component ? target.GetType() : null;
            if (type != null && UniqueComponent(go, type) != target) throw new InvalidOperationException(message);
            return new Redirect {
                owner = owner, property = property, destination = dest,
                member = member, component = type, description = message
            };
        }

        static Object CorrespondingPart(Redirect link, GameObject go)
        {
            if (link.member != null)
            {
                var scope = link.destination.added == null ? link.destination.host : go;
                var path = PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(scope);
                GameObject match = null;
                foreach (var child in go.GetComponentsInChildren<Transform>(true))
                {
                    if (child.gameObject == go || TemplateMember(child.gameObject, path) != link.member) continue;
                    if (match != null) throw new InvalidOperationException(link.description);
                    match = child.gameObject;
                }
                if (match == null) throw new InvalidOperationException(link.description);
                go = match;
            }
            Object part = link.component == null ? (Object)go : UniqueComponent(go, link.component);
            if (part == null) throw new InvalidOperationException(link.description);
            return part;
        }

        // A deletion can clear only a recoverable internal link. An unrelated
        // component's reference or an artist's custom target blocks the edit.
        static void RecordClear(Redirect link)
        {
            var dest = link.destination;
            if (dest.host == null || dest.source == null || !IsUnder(link.owner, dest.host))
                throw new InvalidOperationException(link.description);
            var path = PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(dest.host);
            var original = PrefabUtility.GetCorrespondingObjectFromSourceAtPath(link.owner, path);
            if (original == null) throw new InvalidOperationException(link.description);
            using var so = new SerializedObject(original);
            if (so.FindProperty(link.property)?.objectReferenceValue != CorrespondingPart(link, dest.source))
                throw new InvalidOperationException(link.description);
            var fields = dest.removal.At("cleared").Arr();
            fields.Add(new Dictionary<string, object> { ["owner"] = Gid(original), ["property"] = link.property });
            dest.removal["cleared"] = fields;
        }

        static IEnumerable<(string property, Object target, GameObject go)> ObjectLinks(Component owner)
        {
            using var so = new SerializedObject(owner);
            using var p = so.GetIterator();
            var enter = true;
            HashSet<long> visited = null;
            while (p.Next(enter))
            {
                enter = p.propertyType == SerializedPropertyType.Generic || p.propertyType == SerializedPropertyType.ExposedReference;
                if (p.propertyType == SerializedPropertyType.ManagedReference)
                    enter = (visited ??= new HashSet<long>()).Add(p.managedReferenceId);
                if (p.propertyType != SerializedPropertyType.ObjectReference) continue;
                var target = p.objectReferenceValue;
                if (target == null) continue;
                var go = target as GameObject ?? (target as Component)?.gameObject;
                if (go == null) continue;
                yield return (p.propertyPath, target, go);
            }
        }

        // A saved prefab can reference an instance member through one or
        // several layers of nested instances, or directly in the source asset.
        internal static void CheckMasterLinks(HashSet<GameObject> removed, IEnumerable<string> paths)
        {
            if (removed.Count == 0) return;
            bool Departing(GameObject go) => removed.Contains(go) || SourceChain(go).Any(o => o is GameObject g && removed.Contains(g));
            foreach (var path in paths)
            {
                var root = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                if (root == null) throw new InvalidOperationException("Cannot inspect references in " + path);
                foreach (var owner in root.GetComponentsInChildren<Component>(true))
                {
                    if (owner == null || owner is Transform || Departing(owner.gameObject)) continue;
                    foreach (var (property, _, go) in ObjectLinks(owner))
                        if (Departing(go))
                            throw new InvalidOperationException($"Cannot remove {go.name}, referenced by {path} {owner.name}.{property}.");
                }
            }
        }

        static void RemoveChildren(GameObject scope, Dictionary<GameObject, Destination> outgoing, List<Redirect> references)
        {
            if (outgoing.Count == 0) return;
            GameObject Leaving(Transform t)
            {
                for (; t != null; t = t.parent)
                    if (outgoing.ContainsKey(t.gameObject)) return t.gameObject;
                return null;
            }

            // Use Next, including hidden fields, arrays and persistent UnityEvent
            // targets. Never write the Transform hierarchy's parent/child links.
            foreach (var owner in scope.GetComponentsInChildren<Component>(true))
            {
                if (owner == null || owner is Transform || Leaving(owner.transform) != null) continue;
                foreach (var (property, target, go) in ObjectLinks(owner))
                {
                    var root = Leaving(go.transform);
                    if (root == null) continue;
                    var dest = outgoing[root];
                    var link = Capture(owner, property, target, root, dest);
                    if (dest.added == null && dest.restored == null) RecordClear(link);
                    references.Add(link);
                }
            }
            // Destroying the inherited instance object creates Unity's native
            // removed GameObject override. A tracked added root also owns its
            // tracked descendants, so destroy each top-level subtree once.
            foreach (var root in outgoing.Keys.Where(x => Leaving(x.transform.parent) == null).ToList())
                Object.DestroyImmediate(root);
        }

        static void RepairReferences(List<Redirect> references, Dictionary<string, GameObject> created)
        {
            foreach (var link in references)
            {
                var go = link.destination.restored;
                if (link.destination.added != null) created.TryGetValue(link.destination.added, out go);
                if (link.owner == null || (go == null && (link.destination.added != null || link.destination.removal == null)))
                    throw new InvalidOperationException(link.description);
                var replacement = go == null ? null : CorrespondingPart(link, go);
                using var so = new SerializedObject(link.owner);
                var p = so.FindProperty(link.property);
                if (p == null || p.propertyType != SerializedPropertyType.ObjectReference)
                    throw new InvalidOperationException(link.description);
                if (replacement != null && p.objectReferenceValue == replacement) continue;
                p.objectReferenceValue = replacement;
                so.ApplyModifiedPropertiesWithoutUndo();
                so.Update();
                var saved = so.FindProperty(link.property);
                if (saved == null || saved.objectReferenceValue != replacement ||
                    (replacement == null && saved.objectReferenceInstanceIDValue != 0))
                    throw new InvalidOperationException(link.description);
            }
        }

        static void RestoreCleared(GameObject root, object record, Destination dest, Dictionary<string, Object> sources,
            Dictionary<GameObject, GameObject> members, List<Redirect> references)
        {
            var fields = record.At("cleared").Arr();
            if (fields.Count == 0) return;
            if (dest.added == null && dest.restored == null)
            {
                dest.removal["cleared"] = fields;
                return;
            }
            var path = PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(root);
            var original = sources[record.At("source").Str()] as GameObject;
            foreach (var field in fields)
            {
                var property = field.At("property").Str();
                // Preserve any user edit made while the default was absent.
                if (!sources.TryGetValue(field.At("owner").Str(), out var src) || !(src is Component source)
                    || !members.TryGetValue(source.gameObject, out var go)) continue;
                var owner = go.GetComponents(source.GetType()).SingleOrDefault(c =>
                    PrefabUtility.GetCorrespondingObjectFromSourceAtPath(c, path) == source);
                if (owner == null) continue;
                using var so = new SerializedObject(owner);
                var current = so.FindProperty(property);
                if (current == null || current.propertyType != SerializedPropertyType.ObjectReference ||
                    current.objectReferenceValue != null || current.objectReferenceInstanceIDValue != 0) continue;
                using var asset = new SerializedObject(source);
                var target = asset.FindProperty(property)?.objectReferenceValue;
                if (target == null || !IsUnder(target, original)) continue;
                if (dest.restored != null && current.prefabOverride)
                    PrefabUtility.RevertPropertyOverride(current, InteractionMode.AutomatedAction);
                references.Add(Capture(owner, property, target, original, dest));
            }
        }

        // Reconcile one recorded instance in LoadPrefabContents. The caller
        // saves only on success. Never revert the whole instance.
        internal static bool Reconcile(GameObject host, object desired, object previous,
            Dictionary<string, GameObject> known, Dictionary<string, GameObject> created, Action<string> warn, bool master = false)
        {
            string Template(GameObject go) => PrefabUtility.IsAnyPrefabInstanceRoot(go)
                ? AssetDatabase.AssetPathToGUID(PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(go)) : null;
            var template = desired.At("template").Str();
            if (host == null || EditorUtility.IsPersistent(host) || (master ? host.transform.parent != null || template != null : template == null)
                || Template(host) != template)
                throw new InvalidOperationException($"Cannot edit instance {desired.At("key").Str()} of prefab {template}.");

            var old = previous.At("added").Arr().ToDictionary(e => e.At("key").Str());
            var next = desired.At("added").Arr();
            var byKey = next.ToDictionary(e => e.At("key").Str());
            var bound = new Dictionary<string, GameObject> { [desired.At("unity").Str()] = host };
            var outgoing = new Dictionary<GameObject, Destination>();
            var scopes = new List<(GameObject root, object plan, object record)> { (host, desired, previous) };
            var path = master ? null : AssetDatabase.GUIDToAssetPath(template);
            foreach (var pair in old)
            {
                var record = pair.Value;
                var id = record.At("unity").Str();
                if (id == null || !known.TryGetValue(id, out var go) || go == null || go == host || !IsUnder(go, host)
                    || !master && PrefabUtility.GetCorrespondingObjectFromSourceAtPath(go, path) != null
                    || Template(go) != record.At("template").Str())
                    throw new InvalidOperationException($"Recorded addition {pair.Key} has changed in {host.name}.");
                byKey.TryGetValue(pair.Key, out var plan);
                if (plan != null && plan.At("template").Str() == record.At("template").Str())
                {
                    bound.Add(plan.At("unity").Str(), go);
                    scopes.Add((go, plan, record));
                }
                else outgoing.Add(go, new Destination { added = plan.At("unity").Str() });
            }
            // Replacing a parent also replaces its subtree, even when a
            // descendant keeps the same key.
            for (var i = scopes.Count - 1; i > 0; i--)
            {
                var item = scopes[i];
                if (!outgoing.Keys.Any(root => IsUnder(item.root, root))) continue;
                var id = item.plan.At("unity").Str();
                bound.Remove(id);
                outgoing.Add(item.root, new Destination { added = id });
                scopes.RemoveAt(i);
            }

            var changed = false;
            var references = new List<Redirect>();
            var parents = new HashSet<string>(next.Select(e => e.At("parent").Str()));
            var sources = ResolveAll(scopes.SelectMany(s => s.plan.At("places").Arr()
                .Concat(s.plan.At("removals").Arr()).Concat(s.record.At("removals").Arr()))
                .SelectMany(e => e.At("cleared").Arr().Select(f => f.At("owner").Str()).Append(e.At("source").Str())));
            foreach (var (root, plan, record) in scopes)
            {
                var prior = record.At("removals").Arr().ToDictionary(r => r.At("source").Str());
                var wanted = plan.At("removals").Arr().ToDictionary(r => r.At("source").Str());
                var places = plan.At("places").Arr().Where(p => master || parents.Contains(p.At("unity").Str())).ToList();
                if (prior.Count == 0 && wanted.Count == 0 && places.Count == 0) continue;

                foreach (var source in prior.Keys)
                {
                    sources.TryGetValue(source, out var asset);
                    var removed = PrefabUtility.GetRemovedGameObjects(root).SingleOrDefault(r =>
                        r.assetGameObject != null && r.assetGameObject == asset &&
                        IsUnder(r.parentOfRemovedGameObjectInInstance, root));
                    if (removed == null) throw new InvalidOperationException($"Missing recorded removal {source} in {root.name}.");
                    if (wanted.ContainsKey(source)) continue;
                    removed.Revert(InteractionMode.AutomatedAction);
                    changed = true;
                }
                var members = MembersOf(root);
                foreach (var place in places)
                    bound.Add(place.At("unity").Str(), Member(root, place.At("source").Str(), sources, members));
                foreach (var pair in wanted)
                {
                    if (prior.ContainsKey(pair.Key)) continue;
                    var child = Member(root, pair.Key, sources, members);
                    outgoing.Add(child, Removing(root, pair.Value, sources));
                }
                // The slot source identifies the restored inherited object
                // even when Figma gave the replacement a different key.
                foreach (var pair in prior)
                {
                    var dest = wanted.TryGetValue(pair.Key, out var removal)
                        ? Removing(root, removal, sources)
                        : new Destination { host = root, restored = Member(root, pair.Key, sources, members) };
                    RestoreCleared(root, pair.Value, dest, sources, members, references);
                    var replacement = pair.Value.At("replacement").Str();
                    if (replacement == null) continue;
                    if (!known.TryGetValue(replacement, out var added) || added == null)
                        throw new InvalidOperationException($"Missing recorded replacement {replacement} in {root.name}.");
                    if (!outgoing.ContainsKey(added)) continue;
                    dest.previous = pair.Value.Obj();
                    outgoing[added] = dest;
                }
            }

            // An added child inside a departing subtree can itself belong to
            // the artist. Its parent disappearing must not silently delete it.
            foreach (var root in outgoing.Keys)
                foreach (var t in root.GetComponentsInChildren<Transform>(true))
                    if (!outgoing.ContainsKey(t.gameObject) && (PrefabUtility.IsAddedGameObjectOverride(t.gameObject)
                        || master && (!PrefabUtility.IsPartOfPrefabInstance(t.gameObject) || PrefabUtility.IsOutermostPrefabInstanceRoot(t.gameObject))))
                        throw new InvalidOperationException($"Cannot remove {root.name} with an untracked added child {t.name}.");
            RemoveChildren(host.transform.root.gameObject, outgoing, references);
            var pending = next.Where(e => !bound.ContainsKey(e.At("unity").Str())).ToList();
            if (pending.Count > 0)
            {
                var answer = new Dictionary<string, object> { ["added"] = pending };
                Add(answer, "", host.transform, out _, out _, out var problem, created: bound);
                if (problem != null) warn?.Invoke(problem);
            }
            foreach (var item in next)
            {
                var id = item.At("unity").Str();
                if (!bound.TryGetValue(id, out var go) || go == null || !IsUnder(go, host)
                    || !bound.TryGetValue(item.At("parent").Str(), out var parent) || go.transform.parent != parent.transform)
                    throw new InvalidOperationException($"Cannot place {item.At("key").Str()} under {host.name}.");
                created[id] = go;
                var index = TargetOp.SiblingIndex(item);
                if (index < 0 || go.transform.GetSiblingIndex() == index) continue;
                // Leave an artist's order alone unless the design order changed.
                if (old.TryGetValue(item.At("key").Str(), out var before) && TargetOp.SiblingIndex(before) == index
                    && known[before.At("unity").Str()] == go) continue;
                go.transform.SetSiblingIndex(index);
                changed = true;
            }
            if (master) foreach (var pair in bound) created[pair.Key] = pair.Value;
            RepairReferences(references, bound);
            return changed || outgoing.Count != 0 || pending.Count != 0;
        }
    }
}
