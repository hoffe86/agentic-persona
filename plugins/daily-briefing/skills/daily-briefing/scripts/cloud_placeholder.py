"""Inspect local Windows cloud-placeholder metadata without following links.

Cloud Files tags: https://learn.microsoft.com/en-us/windows/win32/fileio/reparse-point-tags
Python 3.8+ exposes the tag through os.lstat().st_reparse_tag.
"""

import os
import sys


def is_cloud_placeholder(path):
    """Allow only the Cloud Files tag family, never name-surrogate tags."""
    try:
        tag = getattr(os.lstat(path), "st_reparse_tag", 0)
    except OSError:
        return False
    # IO_REPARSE_TAG_CLOUD and CLOUD_1 through CLOUD_F differ in bits 12–15.
    return tag & 0xFFFF0FFF == 0x9000001A


if __name__ == "__main__":
    sys.exit(0 if len(sys.argv) == 2 and is_cloud_placeholder(sys.argv[1]) else 1)
