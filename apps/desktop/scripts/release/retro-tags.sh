#!/usr/bin/env bash
# Retroactive annotated tags for zeroxjohn/friday (plan: handoffs/public/release.md section 5).
# Run from a clone of zeroxjohn/friday. Dry by default: prints what it would do. #40 onwards ships as v0.15.0.
#   bash apps/desktop/scripts/release/retro-tags.sh            check every sha and print the tag commands
#   bash apps/desktop/scripts/release/retro-tags.sh --apply    create the tags locally (never pushes)
# Then review with: git tag -n1 --sort=creatordate
# Push with: git push origin --tags   (before .github/workflows/release.yml lands on main)
set -euo pipefail
apply=0; [[ "${1:-}" == "--apply" ]] && apply=1
git fetch -q origin main --tags
fail=0
while read -r tag sha expect; do
  subject=$(git show -s --format=%s "$sha" 2>/dev/null) || { echo "MISSING $tag $sha"; fail=1; continue; }
  [[ "$subject" == *"$expect"* ]] || { echo "MISMATCH $tag $sha: '$subject' lacks '$expect'"; fail=1; continue; }
  git merge-base --is-ancestor "$sha" origin/main || { echo "NOT ON MAIN $tag $sha"; fail=1; continue; }
  if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then echo "EXISTS $tag"; continue; fi
  date=$(git show -s --format=%cI "$sha")
  msg="friday ${tag#v}: $subject"
  if (( apply )); then
    GIT_COMMITTER_DATE="$date" git tag -a "$tag" "$sha" -m "$msg"
    echo "tagged $tag $sha"
  else
    echo "GIT_COMMITTER_DATE='$date' git tag -a $tag $sha -m \"$msg\""
  fi
done <<'EOF'
v0.1.0 1fbeb46 (#2)
v0.1.1 de607b0 (#3)
v0.1.2 7f322ff (#4)
v0.1.3 014f952 (#5)
v0.2.0 a2a9f0e (#6)
v0.2.1 4f893dd (#7)
v0.3.0 5be0a4d (#8)
v0.4.0 28c7412 (#9)
v0.4.1 aa720e3 (#11)
v0.4.2 3504937 (#10)
v0.5.0 7831465 (#12)
v0.5.1 07d9b2a (#13)
v0.6.0 545f359 (#14)
v0.6.1 692340a (#15)
v0.6.2 8fc39ee (#16)
v0.7.0 0d25ca3 (#17)
v0.7.1 939ca12 (#18)
v0.8.0 f87d9a3 AI step 1
v0.9.0 9a99598 (#23)
v0.9.1 f26ee65 (#24)
v0.9.2 cc569ea (#25)
v0.10.0 d08d21e (#26)
v0.11.0 ae3c6e8 (#27)
v0.11.1 ae09de0 (#28)
v0.11.2 db13ef3 (#29)
v0.12.0 21ac097 (#30)
v0.12.1 af9f504 (#31)
v0.12.2 0921108 (#32)
v0.12.3 9d39d2d (#34)
v0.12.4 eeb74dd (#33)
v0.13.0 76034a1 (#35)
v0.14.0 049231d (#36)
v0.14.1 64cf60e (#37)
v0.14.2 1da8448 (#38)
v0.14.3 592e2db (#39)
EOF
exit $fail
