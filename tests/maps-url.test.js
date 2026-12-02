import { describe, it, expect } from "vitest";
import { coordsFromMapsUrl } from "../modules/orders/lib/maps-url.js";

describe("coordsFromMapsUrl", () => {
  it.each([
    ["el centro de la pantalla", "https://www.google.com/maps/@-31.5375,-68.5364,17z", { lat: -31.5375, lng: -68.5364 }],
    ["?q=lat,lng", "https://maps.google.com/?q=-31.5,-68.52", { lat: -31.5, lng: -68.52 }],
    ["?query= de la API de búsqueda", "https://www.google.com/maps/search/?api=1&query=-31.5%2C-68.52", { lat: -31.5, lng: -68.52 }],
  ])("lee %s", (_, url, coords) => {
    expect(coordsFromMapsUrl(url)).toEqual(coords);
  });

  it("el punto del lugar gana sobre el centro de la pantalla, que puede estar corrido", () => {
    const url =
      "https://www.google.com/maps/place/Mitre+412/@-31.53,-68.53,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d-31.5375!4d-68.5364";
    expect(coordsFromMapsUrl(url)).toEqual({ lat: -31.5375, lng: -68.5364 });
  });

  it("un link corto de «Compartir» no trae coordenadas", () => {
    expect(coordsFromMapsUrl("https://maps.app.goo.gl/AbCdEf123")).toBeNull();
  });

  it("una búsqueda por texto no es una coordenada", () => {
    expect(coordsFromMapsUrl("https://maps.google.com/?q=Mitre+412")).toBeNull();
  });

  it("fuera de rango o no-URL → null", () => {
    expect(coordsFromMapsUrl("https://maps.google.com/?q=-131.5,-68.5")).toBeNull();
    expect(coordsFromMapsUrl("no es un link")).toBeNull();
  });
});
