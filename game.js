const worldWidth = 16;
const worldDepth = 12;
const verticalFieldOfView = Math.PI / 3;
const playerCollisionRadius = 0.12;
const treeHitRadius = 0.5;
const startingPlayer = { x: 8, z: 6, angle: 0, pitch: 0, height: 0, verticalVelocity: 0, grounded: true };
const startingTrees = [
  { x: 6.5, z: 2.5, logs: [true, true, true, true] },
  { x: 11.5, z: 3.5, logs: [true, true, true, true] },
  { x: 3.5, z: 5.5, logs: [true, true, true, true] },
  { x: 4.5, z: 8.5, logs: [true, true, true, true] }
];

function createGroundBlocks() {
  const blocks = [];
  for (let x = 0; x < worldWidth; x += 1) {
    for (let z = 0; z < worldDepth; z += 1) {
      blocks.push({
        x: x + 0.5,
        z: z + 0.5,
        rotation: ((x * 7 + z * 11) % 4) * Math.PI / 2,
        mined: false
      });
    }
  }
  return blocks;
}

let inventory = Array(9).fill(null);
let selectedIndex = -1;
let trees = structuredClone(startingTrees);
let groundBlocks = createGroundBlocks();
let placedBlocks = [];
const player = { ...startingPlayer, speed: 3.2, turnSpeed: 2.3 };
const pressedKeys = new Set();
let lastFrameTime = 0;
let isThirdPerson = false;
let isLooking = false;
let isRightMouseDown = false;
let pointerLockActive = false;
let isMining = false;
let lastPointerX = 0;
let lastPointerY = 0;
let mineProgress = 0;
let mineTargetId = null;
let currentMineTarget = null;
let gameMessageUntil = 0;
const miningDuration = 0.9;
const maximumMiningDistance = 7;

const inventoryElement = document.getElementById("inventory");
const resetButton = document.getElementById("reset-button");
const gameCanvas = document.getElementById("world");
const gameMessage = document.getElementById("game-message");
const gameError = document.getElementById("game-error");
const viewMode = document.getElementById("view-mode");
const mineHud = document.getElementById("mine-hud");
const mineLabel = document.getElementById("mine-label");
const mineProgressElement = document.getElementById("mine-progress");
const gl = gameCanvas.getContext("webgl", { antialias: true });

if (!gl) {
  gameError.hidden = false;
  gameError.textContent = "This browser does not support WebGL, so the 3D world cannot be displayed.";
  throw new Error("WebGL is not available in this browser.");
}

function renderInventory() {
  inventoryElement.replaceChildren();

  inventory.forEach((item, index) => {
    const slot = document.createElement("button");
    slot.type = "button";
    slot.className = `slot${index === selectedIndex ? " selected" : ""}`;
    slot.setAttribute("aria-label", item ? `${item.name}, ${item.count}` : "Empty slot");

    if (item) {
      slot.textContent = item.icon;
      const count = document.createElement("span");
      count.className = "slot-count";
      count.textContent = item.count;
      slot.appendChild(count);
    }

    slot.addEventListener("click", () => {
      if (inventory[index]) {
        selectedIndex = index;
        renderInventory();
      }
    });

    inventoryElement.appendChild(slot);
  });
}

function getGroundHeightAt(x, z) {
  const blockX = Math.floor(x);
  const blockZ = Math.floor(z);
  if (blockX < 0 || blockZ < 0 || blockX >= worldWidth || blockZ >= worldDepth) return 0;
  return groundBlocks[blockX * worldDepth + blockZ].mined ? -1 : 0;
}

function overlapsPlacedBlock(x, z, block) {
  return (
    Math.abs(x - block.x) < 0.5 + playerCollisionRadius &&
    Math.abs(z - block.z) < 0.5 + playerCollisionRadius
  );
}

function getSupportHeightAt(x, z, maxHeight) {
  let supportHeight = getGroundHeightAt(x, z);
  placedBlocks.forEach((block) => {
    const blockTop = block.y + 0.5;
    if (overlapsPlacedBlock(x, z, block) && blockTop <= maxHeight + 0.001) {
      supportHeight = Math.max(supportHeight, blockTop);
    }
  });
  return supportHeight;
}

function getLandingHeightAt(x, z, previousHeight, nextHeight) {
  if (player.verticalVelocity > 0) return null;

  let landingHeight = null;
  const groundHeight = getGroundHeightAt(x, z);
  if (previousHeight >= groundHeight && nextHeight <= groundHeight) {
    landingHeight = groundHeight;
  }

  placedBlocks.forEach((block) => {
    const blockTop = block.y + 0.5;
    if (
      overlapsPlacedBlock(x, z, block) &&
      previousHeight >= blockTop &&
      nextHeight <= blockTop &&
      (landingHeight === null || blockTop > landingHeight)
    ) {
      landingHeight = blockTop;
    }
  });
  return landingHeight;
}

function isSolid(x, z) {
  if (
    x < playerCollisionRadius ||
    z < playerCollisionRadius ||
    x > worldWidth - playerCollisionRadius ||
    z > worldDepth - playerCollisionRadius
  ) {
    return true;
  }

  if (player.height < 0 && getGroundHeightAt(x, z) > player.height) return true;

  if (trees.some((tree) =>
    tree.logs[0] && Math.hypot(x - tree.x, z - tree.z) < treeHitRadius + playerCollisionRadius
  )) {
    return true;
  }

  return placedBlocks.some((block) =>
    overlapsPlacedBlock(x, z, block) &&
    player.height < block.y + 0.5 &&
    player.height + 1.9 > block.y - 0.5
  );
}

function compileShader(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) || "Unknown shader compilation error.";
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

function createProgram() {
  const vertexShader = compileShader(gl.VERTEX_SHADER, `
    attribute vec3 aPosition;
    attribute float aShade;
    attribute vec2 aUv;
    uniform mat4 uMatrix;
    varying float vShade;
    varying vec2 vUv;

    void main() {
      gl_Position = uMatrix * vec4(aPosition, 1.0);
      vShade = aShade;
      vUv = aUv;
    }
  `);
  const fragmentShader = compileShader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    uniform vec3 uColor;
    uniform sampler2D uOakTexture;
    uniform sampler2D uGrassTexture;
    uniform sampler2D uDirtTexture;
    uniform sampler2D uCrackTexture;
    uniform float uUseOakTexture;
    uniform float uUseGrassTexture;
    uniform float uUseDirtTexture;
    uniform float uCrackProgress;
    varying vec2 vUv;
    varying float vShade;

    void main() {
      vec3 textureColor = mix(vec3(1.0), texture2D(uOakTexture, vUv).rgb, uUseOakTexture);
      textureColor = mix(textureColor, texture2D(uGrassTexture, vUv).rgb, uUseGrassTexture);
      textureColor = mix(textureColor, texture2D(uDirtTexture, vUv).rgb, uUseDirtTexture);
      vec4 crack = texture2D(uCrackTexture, vUv);
      float crackAmount = crack.a * step(crack.r, uCrackProgress);
      vec3 surface = uColor * textureColor * vShade;
      gl_FragColor = vec4(mix(surface, vec3(0.035, 0.022, 0.012), crackAmount * 0.92), 1.0);
    }
  `);
  const shaderProgram = gl.createProgram();
  gl.attachShader(shaderProgram, vertexShader);
  gl.attachShader(shaderProgram, fragmentShader);
  gl.linkProgram(shaderProgram);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);

  if (!gl.getProgramParameter(shaderProgram, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(shaderProgram) || "Unknown shader link error.";
    gl.deleteProgram(shaderProgram);
    throw new Error(message);
  }

  return shaderProgram;
}

let program;
try {
  program = createProgram();
} catch (error) {
  gameError.hidden = false;
  gameError.textContent = `Unable to start the 3D renderer: ${error.message}`;
  throw error;
}

const positionAttribute = gl.getAttribLocation(program, "aPosition");
const shadeAttribute = gl.getAttribLocation(program, "aShade");
const uvAttribute = gl.getAttribLocation(program, "aUv");
const matrixUniform = gl.getUniformLocation(program, "uMatrix");
const colorUniform = gl.getUniformLocation(program, "uColor");
const oakTextureUniform = gl.getUniformLocation(program, "uOakTexture");
const grassTextureUniform = gl.getUniformLocation(program, "uGrassTexture");
const dirtTextureUniform = gl.getUniformLocation(program, "uDirtTexture");
const crackTextureUniform = gl.getUniformLocation(program, "uCrackTexture");
const useOakTextureUniform = gl.getUniformLocation(program, "uUseOakTexture");
const useGrassTextureUniform = gl.getUniformLocation(program, "uUseGrassTexture");
const useDirtTextureUniform = gl.getUniformLocation(program, "uUseDirtTexture");
const crackProgressUniform = gl.getUniformLocation(program, "uCrackProgress");

function createCubeVertices() {
  const vertices = [];
  function face(a, b, c, d, shade, endGrain = false) {
    const uStart = endGrain ? 0.5 : 0;
    const uEnd = endGrain ? 1 : 0.5;
    const uv = [[uStart, 0], [uStart, 1], [uEnd, 1], [uEnd, 0]];
    [[a, uv[0]], [b, uv[1]], [c, uv[2]], [a, uv[0]], [c, uv[2]], [d, uv[3]]]
      .forEach(([point, coordinates]) => vertices.push(
        point[0], point[1], point[2], shade, coordinates[0], coordinates[1]
      ));
  }

  face([-0.5, 0.5, -0.5], [-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], 1.2, true);
  face([-0.5, -0.5, 0.5], [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], 0.55, true);
  face([-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5], 0.9);
  face([0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5], 0.72);
  face([-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5], 0.78);
  face([0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5], 1.0);
  return new Float32Array(vertices);
}

const cubeBuffer = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, cubeBuffer);
gl.bufferData(gl.ARRAY_BUFFER, createCubeVertices(), gl.STATIC_DRAW);
gl.useProgram(program);
gl.enableVertexAttribArray(positionAttribute);
gl.enableVertexAttribArray(shadeAttribute);
gl.enableVertexAttribArray(uvAttribute);
gl.vertexAttribPointer(positionAttribute, 3, gl.FLOAT, false, 24, 0);
gl.vertexAttribPointer(shadeAttribute, 1, gl.FLOAT, false, 24, 12);
gl.vertexAttribPointer(uvAttribute, 2, gl.FLOAT, false, 24, 16);
gl.enable(gl.DEPTH_TEST);
gl.clearColor(0.52, 0.76, 0.9, 1);

function createOakTexture() {
  const textureCanvas = document.createElement("canvas");
  textureCanvas.width = 128;
  textureCanvas.height = 64;
  const textureContext = textureCanvas.getContext("2d");

  textureContext.fillStyle = "#79502b";
  textureContext.fillRect(0, 0, 64, 64);
  for (let y = 2; y < 64; y += 8) {
    const offset = (y * 7) % 13;
    textureContext.fillStyle = y % 3 === 0 ? "#8f6033" : "#654123";
    textureContext.fillRect(0, y, 64, 2 + (y % 5));
    textureContext.fillStyle = "rgba(215, 164, 91, 0.45)";
    textureContext.fillRect(offset, y + 4, 64 - offset, 1);
    textureContext.fillStyle = "rgba(48, 30, 17, 0.45)";
    textureContext.fillRect(0, y + 1, 64, 1);
  }
  textureContext.fillStyle = "#4e321e";
  textureContext.fillRect(0, 0, 64, 3);
  textureContext.fillRect(0, 61, 64, 3);
  [[18, 19], [46, 43]].forEach(([x, y]) => {
    textureContext.fillStyle = "#4e321e";
    textureContext.beginPath();
    textureContext.ellipse(x, y, 9, 5, 0.15, 0, Math.PI * 2);
    textureContext.fill();
    textureContext.fillStyle = "#a8733d";
    textureContext.beginPath();
    textureContext.ellipse(x, y, 4, 2, 0.15, 0, Math.PI * 2);
    textureContext.fill();
  });

  textureContext.fillStyle = "#c59a5b";
  textureContext.fillRect(64, 0, 64, 64);
  [27, 21, 14, 7, 2].forEach((radius, index) => {
    textureContext.beginPath();
    textureContext.ellipse(96, 32, radius, radius * 0.86, 0.08, 0, Math.PI * 2);
    textureContext.strokeStyle = index % 2 === 0 ? "#8b5a2e" : "#dcb775";
    textureContext.lineWidth = index === 4 ? 2 : 1.5;
    textureContext.stroke();
  });

  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textureCanvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

const oakTexture = createOakTexture();
gl.activeTexture(gl.TEXTURE0);
gl.bindTexture(gl.TEXTURE_2D, oakTexture);
gl.uniform1i(oakTextureUniform, 0);

function createGrassTexture() {
  const textureCanvas = document.createElement("canvas");
  textureCanvas.width = 128;
  textureCanvas.height = 64;
  const textureContext = textureCanvas.getContext("2d");
  let seed = 9137;
  const randomInt = (maximum) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % maximum;
  };

  textureContext.fillStyle = "#795331";
  textureContext.fillRect(0, 0, 64, 64);
  const grassEdgeShades = ["#4c8735", "#589840", "#629f43", "#4c8e36"];
  for (let x = 0; x < 64; x += 4) {
    const height = 7 + randomInt(6);
    textureContext.fillStyle = grassEdgeShades[randomInt(grassEdgeShades.length)];
    textureContext.fillRect(x, 0, 4, height);
    textureContext.fillStyle = "#427d31";
    textureContext.fillRect(x, height, 4, 2);
  }
  const dirtShades = ["#684729", "#875d36", "#76502f", "#815735"];
  for (let index = 0; index < 115; index += 1) {
    textureContext.fillStyle = dirtShades[randomInt(dirtShades.length)];
    textureContext.fillRect(randomInt(64), 12 + randomInt(52), 1 + randomInt(4), 1 + randomInt(3));
  }

  textureContext.fillStyle = "#5b9b3e";
  textureContext.fillRect(64, 0, 64, 64);
  const grassShades = ["#518d39", "#66a847", "#70ad4c", "#4b8736", "#609f41"];
  for (let index = 0; index < 250; index += 1) {
    textureContext.fillStyle = grassShades[randomInt(grassShades.length)];
    textureContext.fillRect(64 + randomInt(64), randomInt(64), 1 + randomInt(3), 1 + randomInt(3));
  }
  for (let index = 0; index < 18; index += 1) {
    const x = 64 + randomInt(64);
    const y = randomInt(64);
    textureContext.fillStyle = "#407b31";
    textureContext.fillRect(x, y, 1, 3 + randomInt(3));
    textureContext.fillRect(x - 1, y + 2, 3, 1);
  }

  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textureCanvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

const grassTexture = createGrassTexture();
gl.activeTexture(gl.TEXTURE2);
gl.bindTexture(gl.TEXTURE_2D, grassTexture);
gl.uniform1i(grassTextureUniform, 2);

function createDirtTexture() {
  const textureCanvas = document.createElement("canvas");
  textureCanvas.width = 128;
  textureCanvas.height = 64;
  const textureContext = textureCanvas.getContext("2d");
  let seed = 2671;
  const randomInt = (maximum) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % maximum;
  };
  const dirtShades = ["#765331", "#815c38", "#6d4b2d", "#8a623b"];

  textureContext.fillStyle = "#795532";
  textureContext.fillRect(0, 0, 128, 64);
  for (let index = 0; index < 280; index += 1) {
    textureContext.fillStyle = dirtShades[randomInt(dirtShades.length)];
    textureContext.fillRect(randomInt(128), randomInt(64), 1 + randomInt(3), 1 + randomInt(3));
  }

  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textureCanvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

const dirtTexture = createDirtTexture();
gl.activeTexture(gl.TEXTURE3);
gl.bindTexture(gl.TEXTURE_2D, dirtTexture);
gl.uniform1i(dirtTextureUniform, 3);

function createCrackTexture() {
  const textureCanvas = document.createElement("canvas");
  textureCanvas.width = 128;
  textureCanvas.height = 64;
  const textureContext = textureCanvas.getContext("2d");

  function crack(points, progress, width) {
    textureContext.beginPath();
    textureContext.moveTo(points[0][0], points[0][1]);
    points.slice(1).forEach(([x, y]) => textureContext.lineTo(x, y));
    textureContext.strokeStyle = `rgba(${Math.round(progress * 255)}, 0, 0, 1)`;
    textureContext.lineWidth = width;
    textureContext.lineJoin = "round";
    textureContext.lineCap = "round";
    textureContext.stroke();
  }

  crack([[31, 0], [27, 9], [34, 17], [29, 27], [36, 36], [30, 47], [34, 55], [31, 64]], 0.06, 3);
  crack([[28, 12], [20, 17], [16, 25], [9, 28]], 0.28, 2);
  crack([[33, 18], [43, 21], [48, 29], [56, 32]], 0.38, 2);
  crack([[31, 34], [22, 38], [18, 46], [9, 50]], 0.5, 2);
  crack([[32, 48], [42, 52], [47, 59]], 0.66, 1.5);
  crack([[20, 17], [18, 10], [13, 6]], 0.78, 1.5);
  crack([[44, 22], [49, 15], [55, 12]], 0.88, 1.5);

  crack([[96, 6], [91, 17], [98, 26], [93, 36], [100, 47], [96, 58]], 0.06, 2.5);
  crack([[93, 19], [82, 23], [77, 29]], 0.34, 1.8);
  crack([[97, 33], [108, 38], [115, 44]], 0.58, 1.8);
  crack([[94, 44], [85, 50], [82, 57]], 0.82, 1.5);

  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textureCanvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

const crackTexture = createCrackTexture();
gl.activeTexture(gl.TEXTURE1);
gl.bindTexture(gl.TEXTURE_2D, crackTexture);
gl.uniform1i(crackTextureUniform, 1);

function multiplyMatrices(a, b) {
  const result = new Float32Array(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      for (let index = 0; index < 4; index += 1) {
        result[column * 4 + row] += a[index * 4 + row] * b[column * 4 + index];
      }
    }
  }
  return result;
}

function perspectiveMatrix(fieldOfView, aspect, near, far) {
  const scale = 1 / Math.tan(fieldOfView / 2);
  const range = 1 / (near - far);
  return new Float32Array([
    scale / aspect, 0, 0, 0,
    0, scale, 0, 0,
    0, 0, (near + far) * range, -1,
    0, 0, 2 * near * far * range, 0
  ]);
}

function normalize(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return vector.map((value) => value / length);
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function lookAtMatrix(eye, target) {
  const zAxis = normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const xAxis = normalize(cross([0, 1, 0], zAxis));
  const yAxis = cross(zAxis, xAxis);
  return new Float32Array([
    xAxis[0], yAxis[0], zAxis[0], 0,
    xAxis[1], yAxis[1], zAxis[1], 0,
    xAxis[2], yAxis[2], zAxis[2], 0,
    -dot(xAxis, eye), -dot(yAxis, eye), -dot(zAxis, eye), 1
  ]);
}

function modelMatrix(position, scale, angle = 0) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return new Float32Array([
    cosine * scale[0], 0, -sine * scale[0], 0,
    0, scale[1], 0, 0,
    sine * scale[2], 0, cosine * scale[2], 0,
    position[0], position[1], position[2], 1
  ]);
}

function drawCube(viewProjection, position, scale, color, angle = 0, useOakTexture = false, crackProgress = 0, useGrassTexture = false, useDirtTexture = false) {
  const matrix = multiplyMatrices(viewProjection, modelMatrix(position, scale, angle));
  gl.uniformMatrix4fv(matrixUniform, false, matrix);
  gl.uniform3fv(colorUniform, color);
  gl.uniform1f(useOakTextureUniform, useOakTexture ? 1 : 0);
  gl.uniform1f(useGrassTextureUniform, useGrassTexture ? 1 : 0);
  gl.uniform1f(useDirtTextureUniform, useDirtTexture ? 1 : 0);
  gl.uniform1f(crackProgressUniform, crackProgress);
  gl.drawArrays(gl.TRIANGLES, 0, 36);
}

function cameraDirection() {
  const pitchCosine = Math.cos(player.pitch);
  return [
    Math.sin(player.angle) * pitchCosine,
    Math.sin(player.pitch),
    -Math.cos(player.angle) * pitchCosine
  ];
}

function getCameraPose() {
  const direction = cameraDirection();
  let eye;
  if (isThirdPerson) {
    const distanceBehindPlayer = 3.5;
    eye = [
      player.x - Math.sin(player.angle) * distanceBehindPlayer,
      2.5 + player.height,
      player.z + Math.cos(player.angle) * distanceBehindPlayer
    ];
  } else {
    eye = [player.x, 1.65 + player.height, player.z];
  }
  const target = [
    eye[0] + direction[0] * 8,
    isThirdPerson ? 1.1 + player.height + Math.sin(player.pitch) * 4 : eye[1] + direction[1] * 8,
    eye[2] + direction[2] * 8
  ];
  return { eye, target, direction: normalize([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]) };
}

function getViewProjection() {
  const { eye, target } = getCameraPose();
  const view = lookAtMatrix(eye, target);
  const projection = perspectiveMatrix(verticalFieldOfView, gameCanvas.width / gameCanvas.height, 0.1, 160);
  return multiplyMatrices(projection, view);
}

function drawTree(viewProjection, tree) {
  tree.logs.forEach((hasLog, index) => {
    if (!hasLog) return;
    const isTargeted = currentMineTarget?.type === "log" &&
      currentMineTarget.tree === tree &&
      currentMineTarget.logIndex === index;
    const crackProgress = isTargeted && isMining ? mineProgress / miningDuration : 0;
    drawCube(viewProjection, [tree.x, index + 0.5, tree.z], [1, 1, 1], [1, 1, 1], 0, true, crackProgress);
  });
  drawCube(viewProjection, [tree.x, 4.25, tree.z], [1.8, 1.35, 1.8], [0.12, 0.42, 0.13]);
  drawCube(viewProjection, [tree.x, 4.95, tree.z], [1.25, 0.9, 1.25], [0.17, 0.52, 0.16]);
  drawCube(viewProjection, [tree.x - 0.62, 4, tree.z], [0.62, 0.8, 0.75], [0.14, 0.46, 0.14]);
  drawCube(viewProjection, [tree.x + 0.62, 4, tree.z], [0.62, 0.8, 0.75], [0.14, 0.46, 0.14]);
}

function drawGround(viewProjection) {
  drawCube(viewProjection, [worldWidth / 2, -1.05, worldDepth / 2], [worldWidth, 0.1, worldDepth], [0.34, 0.21, 0.1]);
  groundBlocks.forEach((block) => {
    if (block.mined) return;
    const isTargeted = currentMineTarget?.type === "ground" && currentMineTarget.block === block;
    const crackProgress = isTargeted && isMining ? mineProgress / miningDuration : 0;
    drawCube(viewProjection, [block.x, -0.5, block.z], [1, 1, 1], [1, 1, 1], block.rotation, false, crackProgress, true);
  });
}

function rayBoxDistance(origin, direction, min, max) {
  let near = 0;
  let far = Infinity;

  for (let axis = 0; axis < 3; axis += 1) {
    if (Math.abs(direction[axis]) < 0.000001) {
      if (origin[axis] < min[axis] || origin[axis] > max[axis]) return null;
      continue;
    }

    const first = (min[axis] - origin[axis]) / direction[axis];
    const second = (max[axis] - origin[axis]) / direction[axis];
    near = Math.max(near, Math.min(first, second));
    far = Math.min(far, Math.max(first, second));
    if (near > far) return null;
  }

  return far < 0 ? null : near;
}

function getMiningTarget() {
  const { eye, direction } = getCameraPose();
  let closest = null;
  const considerTarget = (type, data, center, id) => {
    const halfSize = [0.5, 0.5, 0.5];
    const distance = rayBoxDistance(
      eye,
      direction,
      center.map((value, axis) => value - halfSize[axis]),
      center.map((value, axis) => value + halfSize[axis])
    );
    if (distance === null || distance > maximumMiningDistance) return;
    if (!closest || distance < closest.distance) {
      closest = { type, ...data, center, halfSize, distance, id };
    }
  };

  trees.forEach((tree, treeIndex) => {
    tree.logs.forEach((hasLog, logIndex) => {
      if (!hasLog) return;
      const center = [tree.x, logIndex + 0.5, tree.z];
      considerTarget("log", { tree, treeIndex, logIndex }, center, `log:${treeIndex}:${logIndex}`);
    });
  });

  groundBlocks.forEach((block) => {
    if (block.mined) return;
    const center = [block.x, -0.5, block.z];
    considerTarget("ground", { block }, center, `ground:${block.x}:${block.z}`);
  });

  placedBlocks.forEach((block) => {
    const center = [block.x, block.y, block.z];
    considerTarget("placed", { block }, center, `placed:${block.x}:${block.y}:${block.z}`);
  });

  return closest;
}

function getPlacementPosition(target) {
  const { eye, direction } = getCameraPose();
  const hitPoint = eye.map((value, axis) => value + direction[axis] * target.distance);
  const candidates = [];
  target.center.forEach((center, axis) => {
    candidates.push({ axis, sign: -1, distance: Math.abs(hitPoint[axis] - (center - target.halfSize[axis])) });
    candidates.push({ axis, sign: 1, distance: Math.abs(hitPoint[axis] - (center + target.halfSize[axis])) });
  });
  candidates.sort((a, b) => a.distance - b.distance);
  const face = [0, 0, 0];
  face[candidates[0].axis] = candidates[0].sign;
  return target.center.map((value, axis) => value + face[axis]);
}

function isBlockPositionOccupied(position) {
  const overlaps = (center) => position.every((value, axis) => Math.abs(value - center[axis]) < 1);
  if (
    position[0] < 0.5 || position[0] > worldWidth - 0.5 ||
    position[2] < 0.5 || position[2] > worldDepth - 0.5
  ) {
    return true;
  }

  if (groundBlocks.some((block) => !block.mined && overlaps([block.x, -0.5, block.z]))) return true;
  if (placedBlocks.some((block) => overlaps([block.x, block.y, block.z]))) return true;
  if (trees.some((tree) => tree.logs.some((hasLog, index) =>
    hasLog && overlaps([tree.x, index + 0.5, tree.z])
  ))) {
    return true;
  }

  const overlapsPlayer =
    Math.abs(position[0] - player.x) < 0.5 + playerCollisionRadius &&
    Math.abs(position[2] - player.z) < 0.5 + playerCollisionRadius &&
    player.height < position[1] + 0.5 &&
    player.height + 1.9 > position[1] - 0.5;
  return overlapsPlayer;
}

function placeSelectedBlock() {
  const item = inventory[selectedIndex];
  if (!item) {
    showGameMessage("Mine a block and select it in your hotbar first.");
    return;
  }

  if (!["Dirt Block", "Oak Log"].includes(item.name)) {
    showGameMessage("That item cannot be placed.");
    return;
  }

  const target = getMiningTarget();
  if (!target) {
    showGameMessage("Aim at a block surface to place a block.");
    return;
  }

  const position = getPlacementPosition(target);
  if (isBlockPositionOccupied(position)) {
    showGameMessage("There is not enough room to place a block there.");
    return;
  }

  placedBlocks.push({
    x: position[0],
    y: position[1],
    z: position[2],
    itemName: item.name,
    icon: item.icon
  });
  item.count -= 1;
  if (item.count === 0) {
    inventory[selectedIndex] = null;
    selectedIndex = inventory.findIndex((slot) => slot !== null);
  }
  renderInventory();
  showGameMessage(`Placed ${item.name}.`);
}

function drawPlayer(viewProjection) {
  const jump = player.height;
  drawCube(viewProjection, [player.x, 1.03 + jump, player.z], [0.62, 0.9, 0.38], [0.12, 0.25, 0.72], player.angle);
  drawCube(viewProjection, [player.x, 1.68 + jump, player.z], [0.48, 0.48, 0.46], [0.68, 0.48, 0.28], player.angle);
  drawCube(viewProjection, [player.x, 1.93 + jump, player.z], [0.5, 0.12, 0.5], [0.28, 0.16, 0.08], player.angle);
  drawCube(viewProjection, [player.x - 0.19, 0.36 + jump, player.z], [0.2, 0.68, 0.3], [0.25, 0.18, 0.12], player.angle);
  drawCube(viewProjection, [player.x + 0.19, 0.36 + jump, player.z], [0.2, 0.68, 0.3], [0.25, 0.18, 0.12], player.angle);
}

function drawPlacedBlocks(viewProjection) {
  placedBlocks.forEach((block) => {
    const isTargeted = currentMineTarget?.type === "placed" && currentMineTarget.block === block;
    const crackProgress = isTargeted && isMining ? mineProgress / miningDuration : 0;
    if (block.itemName === "Oak Log") {
      drawCube(viewProjection, [block.x, block.y, block.z], [1, 1, 1], [1, 1, 1], 0, true, crackProgress);
    } else {
      drawCube(viewProjection, [block.x, block.y, block.z], [1, 1, 1], [1, 1, 1], 0, false, crackProgress, false, true);
    }
  });
}

function resizeCanvas() {
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(gameCanvas.clientWidth * pixelRatio));
  const height = Math.max(1, Math.round(gameCanvas.clientHeight * pixelRatio));
  if (gameCanvas.width !== width || gameCanvas.height !== height) {
    gameCanvas.width = width;
    gameCanvas.height = height;
  }
  gl.viewport(0, 0, gameCanvas.width, gameCanvas.height);
}

function drawWorld(timestamp) {
  resizeCanvas();
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(program);
  const matrix = getViewProjection();

  drawGround(matrix);
  drawPlacedBlocks(matrix);
  trees.forEach((tree) => drawTree(matrix, tree));
  if (isThirdPerson) drawPlayer(matrix);
}

function addMinedItem(name, icon) {
  let slotIndex = inventory.findIndex((item) => item && item.name === name && item.count < 64);
  if (slotIndex === -1) slotIndex = inventory.findIndex((item) => item === null);
  if (slotIndex === -1) return false;

  if (inventory[slotIndex]) {
    inventory[slotIndex].count += 1;
  } else {
    inventory[slotIndex] = { name, icon, count: 1 };
  }
  selectedIndex = slotIndex;
  renderInventory();
  return true;
}

function updateMining(elapsed) {
  const target = getMiningTarget();
  currentMineTarget = target;
  if (!target) {
    mineHud.hidden = true;
    mineProgress = 0;
    mineTargetId = null;
    return;
  }

  mineHud.hidden = false;
  if (mineTargetId !== target.id) {
    mineProgress = 0;
    mineTargetId = target.id;
  }

  const itemName = target.type === "log"
    ? "Oak Log"
    : target.type === "placed"
      ? target.block.itemName
      : "Dirt Block";
  const itemIcon = target.type === "log"
    ? "🪵"
    : target.type === "placed"
      ? target.block.icon
      : "🟫";
  if (!isMining) {
    mineLabel.textContent = `Hold left-click to mine ${itemName}`;
    mineProgress = 0;
    mineProgressElement.style.width = "0%";
    return;
  }

  mineProgress += elapsed;
  mineLabel.textContent = `Mining ${itemName}...`;
  mineProgressElement.style.width = `${Math.min(100, (mineProgress / miningDuration) * 100)}%`;
  if (mineProgress < miningDuration) return;

  if (!addMinedItem(itemName, itemIcon)) {
    mineLabel.textContent = "Inventory full";
  } else {
    if (target.type === "log") {
      target.tree.logs[target.logIndex] = false;
    } else if (target.type === "ground") {
      target.block.mined = true;
    } else {
      placedBlocks.splice(placedBlocks.indexOf(target.block), 1);
    }
    showGameMessage(`Mined ${itemName}.`);
  }
  isMining = false;
  mineProgress = 0;
  mineTargetId = null;
  currentMineTarget = null;
}

function setViewMode(thirdPerson) {
  if (thirdPerson && document.pointerLockElement === gameCanvas) {
    document.exitPointerLock();
  }
  isThirdPerson = thirdPerson;
  viewMode.textContent = isThirdPerson ? "Third person" : "First person";
}

function showGameMessage(message) {
  gameMessage.textContent = message;
  gameMessageUntil = performance.now() + 2000;
}

function updateMessage() {
  if (performance.now() < gameMessageUntil) return;
  gameMessage.textContent = "Mine blocks for materials, select one in your hotbar, then press F to place it.";
}

function gameLoop(timestamp) {
  const elapsed = lastFrameTime ? Math.min((timestamp - lastFrameTime) / 1000, 0.05) : 0;
  lastFrameTime = timestamp;

  if (pressedKeys.has("arrowleft")) player.angle -= player.turnSpeed * elapsed;
  if (pressedKeys.has("arrowright")) player.angle += player.turnSpeed * elapsed;

  let forward = 0;
  let strafe = 0;
  if (pressedKeys.has("w")) forward += 1;
  if (pressedKeys.has("s")) forward -= 1;
  if (pressedKeys.has("a")) strafe -= 1;
  if (pressedKeys.has("d")) strafe += 1;

  if (forward !== 0 || strafe !== 0) {
    const length = Math.hypot(forward, strafe);
    const moveX = (
      Math.sin(player.angle) * forward + Math.cos(player.angle) * strafe
    ) / length * player.speed * elapsed;
    const moveZ = (
      -Math.cos(player.angle) * forward + Math.sin(player.angle) * strafe
    ) / length * player.speed * elapsed;
    if (!isSolid(player.x + moveX, player.z)) player.x += moveX;
    if (!isSolid(player.x, player.z + moveZ)) player.z += moveZ;
  }

  let groundHeight = getSupportHeightAt(player.x, player.z, player.height);
  if (player.grounded && player.height > groundHeight) {
    player.grounded = false;
    player.verticalVelocity = 0;
  }

  if (!player.grounded) {
    const previousHeight = player.height;
    player.height += player.verticalVelocity * elapsed;
    player.verticalVelocity -= 18 * elapsed;
    groundHeight = getLandingHeightAt(player.x, player.z, previousHeight, player.height);
    if (groundHeight !== null) {
      player.height = groundHeight;
      player.verticalVelocity = 0;
      player.grounded = true;
    }
  }

  updateMining(elapsed);
  drawWorld(timestamp);
  updateMessage();
  requestAnimationFrame(gameLoop);
}

window.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  if (["arrowleft", "arrowright"].includes(key)) event.preventDefault();

  if (key === " ") {
    event.preventDefault();
    if (!event.repeat && player.grounded) {
      player.verticalVelocity = 7;
      player.grounded = false;
    }
  } else if (key === "f" && !event.repeat) {
    placeSelectedBlock();
  } else if (key === "g" && !event.repeat) {
    setViewMode(!isThirdPerson);
  } else {
    pressedKeys.add(key);
  }
});

window.addEventListener("keyup", (event) => {
  pressedKeys.delete(event.key.toLowerCase());
});

window.addEventListener("blur", () => {
  pressedKeys.clear();
  isLooking = false;
  isRightMouseDown = false;
  isMining = false;
  mineProgress = 0;
  mineTargetId = null;
  gameCanvas.classList.remove("looking");
  if (document.pointerLockElement === gameCanvas) document.exitPointerLock();
});

function showPointerLockFallback() {
  gameError.hidden = false;
  gameError.textContent = "Mouse lock is unavailable. Right-click dragging will still turn the camera.";
}

document.addEventListener("pointerlockchange", () => {
  if (document.pointerLockElement === gameCanvas) {
    pointerLockActive = true;
    if (isRightMouseDown) {
      gameCanvas.classList.add("looking");
    } else {
      document.exitPointerLock();
    }
    return;
  }

  if (pointerLockActive) {
    pointerLockActive = false;
    isRightMouseDown = false;
    isLooking = false;
    gameCanvas.classList.remove("looking");
    return;
  }

  if (!isRightMouseDown) {
    isLooking = false;
    gameCanvas.classList.remove("looking");
  }
});
document.addEventListener("pointerlockerror", showPointerLockFallback);

gameCanvas.addEventListener("contextmenu", (event) => event.preventDefault());
gameCanvas.addEventListener("mousedown", (event) => {
  event.preventDefault();
  if (event.button === 2) {
    isLooking = true;
    isRightMouseDown = true;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    gameCanvas.classList.add("looking");
    if (!isThirdPerson) {
      try {
        const lockRequest = gameCanvas.requestPointerLock();
        if (lockRequest && typeof lockRequest.catch === "function") {
          lockRequest.catch(showPointerLockFallback);
        }
      } catch (error) {
        showPointerLockFallback();
        console.error("Unable to lock the mouse pointer.", error);
      }
    }
  } else if (event.button === 0) {
    isMining = true;
  }
});

window.addEventListener("mousemove", (event) => {
  if (!isLooking) return;
  const isPointerLocked = document.pointerLockElement === gameCanvas;
  const deltaX = isPointerLocked ? event.movementX : event.clientX - lastPointerX;
  const deltaY = isPointerLocked ? event.movementY : event.clientY - lastPointerY;
  if (!isPointerLocked) {
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
  }
  player.angle += deltaX * 0.006;
  player.pitch = Math.max(-1.15, Math.min(1.15, player.pitch - deltaY * 0.006));
});

window.addEventListener("mouseup", (event) => {
  if (event.button === 2) {
    isRightMouseDown = false;
    isLooking = false;
    gameCanvas.classList.remove("looking");
    if (document.pointerLockElement === gameCanvas) document.exitPointerLock();
  } else if (event.button === 0) {
    isMining = false;
    mineProgress = 0;
    mineTargetId = null;
  }
});

resetButton.addEventListener("click", () => {
  inventory = Array(9).fill(null);
  trees = structuredClone(startingTrees);
  groundBlocks = createGroundBlocks();
  placedBlocks = [];
  player.x = startingPlayer.x;
  player.z = startingPlayer.z;
  player.angle = startingPlayer.angle;
  player.pitch = startingPlayer.pitch;
  player.height = startingPlayer.height;
  player.verticalVelocity = startingPlayer.verticalVelocity;
  player.grounded = startingPlayer.grounded;
  isMining = false;
  mineProgress = 0;
  mineTargetId = null;
  currentMineTarget = null;
  mineHud.hidden = true;
  selectedIndex = -1;
  setViewMode(false);
  gameMessageUntil = 0;
  gameMessage.textContent = "Mine blocks for materials, select one in your hotbar, then press F to place it.";
  renderInventory();
});

renderInventory();
requestAnimationFrame(gameLoop);
