"""Check the synthetic downloads from check-pages.mjs with an independent PDF reader."""
import sys
import pymupdf as pdf


def verify(width, extract, redacted, combined, compact):
    with pdf.open(extract) as doc:
        assert len(doc) == 3 and doc[0].rotation == 90
        assert "Fictional private name" in doc[0].get_text()
        assert "Keep this page" in doc[2].get_text()
        assert doc[1].get_images()
        for page in doc:
            page.get_pixmap()
    with pdf.open(redacted) as doc:
        assert len(doc) == 2 and doc[0].rect == pdf.Rect(0, 0, 600, 400)
        assert not doc.embfile_count()
        for page in doc:
            assert not page.get_text().strip()
            assert not page.get_links() and not list(page.widgets())
            assert len(page.get_images()) == 1
        image = doc[0].get_pixmap(colorspace=pdf.csGRAY)
        # The rotated fictional name occupies the right side of the first page.
        assert max(image.pixel(x, y)[0] for y in range(30, 275) for x in range(500, 550)) < 10
        assert image.pixel(50, 50)[0] > 240
        assert "Fictional private name" not in str(doc.metadata)
    with pdf.open(combined) as doc:
        assert len(doc) == 5 and doc[0].get_images()
        assert "ROTATION-CHECK-731" in doc[3].get_text()
    with pdf.open(compact) as doc:
        assert len(doc) == 1 and doc[0].get_images() and not doc[0].get_text().strip()
    print(f"{width} px · extracted, redacted, combined and compact copies passed")


if __name__ == "__main__":
    if len(sys.argv) != 6:
        sys.exit("Run PAPERWORK_PYTHON=python node scripts/check-pages.mjs while the preview is running.")
    verify(*sys.argv[1:])
