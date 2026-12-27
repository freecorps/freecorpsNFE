- Uma NF-e ou CT-e com texto como `<!DOCTYPE` ou `<?exemplo?>` dentro de um
  comentário ou CDATA deixa de ser recusada na importação, e o visualizador de
  XML do site também a abre. A declaração e a instrução de verdade continuam
  recusadas (#1382). Um arquivo recusado por isso pode ser enviado de novo.
