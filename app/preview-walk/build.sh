# Builds the private preview into /tmp/walkout. Not part of the app or its release.
set -e; cd "$(dirname "$0")/.."; O=/tmp/walkout
npx vite build -c preview-walk/vite.config.ts 2>&1 | grep -iE "error|built" ; mv $O/walk-preview.html $O/index.html
mkdir -p $O/storm $O/fonts $O/art; cp public/storm/{city,walk,spots}.json $O/storm/; cp public/fonts/*.woff2 $O/fonts/; cp public/art/*.svg $O/art/
sed -i 's#url(\(["'"'"']\?\)/\(fonts\|art\)/#url(\1../\2/#g' $O/app/*.css; sed -i 's#"/art/#"./art/#g; s#`/art/#`./art/#g' $O/app/*.js
find $O -type f | wc -l; du -sh $O
