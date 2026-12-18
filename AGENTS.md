# Rebuild examples after every change

After making changes, run `node bin/hwdiagram.mjs render examples/*.yaml --png` in the updated checkout before reporting completion. This regenerates both SVG and PNG files for every example, including those ignored by Git. Verify that every YAML file has both outputs and include any changed tracked examples when committing.
