"""Inspect local Windows cloud-placeholder metadata without following links.

Cloud Files tags: https://learn.microsoft.com/en-us/windows/win32/fileio/reparse-point-tags
"""

import ctypes
from ctypes import wintypes
import re
import stat
import sys


_EXPOSE_PLACEHOLDERS = 2
_INVALID_HANDLE = ctypes.c_void_p(-1).value


class _FindData(ctypes.Structure):
    _fields_ = [
        ("dwFileAttributes", wintypes.DWORD),
        ("ftCreationTime", wintypes.FILETIME),
        ("ftLastAccessTime", wintypes.FILETIME),
        ("ftLastWriteTime", wintypes.FILETIME),
        ("nFileSizeHigh", wintypes.DWORD),
        ("nFileSizeLow", wintypes.DWORD),
        ("dwReserved0", wintypes.DWORD),
        ("dwReserved1", wintypes.DWORD),
        ("cFileName", wintypes.WCHAR * 260),
        ("cAlternateFileName", wintypes.WCHAR * 14),
    ]


def is_cloud_placeholder(path):
    """Allow only Windows Cloud Files tags, using metadata without opening the file."""
    if sys.platform != "win32":
        return False

    # FindFirstFileW takes a pattern and cannot query a drive root directly.
    # Never strip a drive root into a drive-relative lookup.
    path = path.replace("/", "\\").rstrip("\\")
    if not re.fullmatch(r"[A-Za-z]:\\[^*?\x00]+", path):
        return False

    try:
        kernel32 = ctypes.WinDLL("kernel32")
        set_mode = ctypes.WinDLL("ntdll").RtlSetThreadPlaceholderCompatibilityMode
    except (OSError, AttributeError):
        return False

    set_mode.argtypes = (ctypes.c_byte,)
    set_mode.restype = ctypes.c_byte
    find_first = kernel32.FindFirstFileW
    find_first.argtypes = (wintypes.LPCWSTR, ctypes.POINTER(_FindData))
    find_first.restype = wintypes.HANDLE
    find_close = kernel32.FindClose
    find_close.argtypes = (wintypes.HANDLE,)
    find_close.restype = wintypes.BOOL

    data = _FindData()
    # Windows can disguise Cloud Files metadata for python.exe, even for native queries.
    previous_mode = set_mode(_EXPOSE_PLACEHOLDERS)
    if previous_mode < 0:
        return False

    try:
        handle = find_first(path, ctypes.byref(data))
        closed = handle not in (None, _INVALID_HANDLE) and find_close(handle)
    finally:
        restored = set_mode(previous_mode)

    if not closed or restored < 0 or not data.dwFileAttributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return False

    # IO_REPARSE_TAG_CLOUD and CLOUD_1 through CLOUD_F differ in bits 12–15.
    return data.dwReserved0 & 0xFFFF0FFF == 0x9000001A


if __name__ == "__main__":
    sys.exit(0 if len(sys.argv) == 2 and is_cloud_placeholder(sys.argv[1]) else 1)
